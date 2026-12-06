import { canonicalize, FedoraError, newId, VerdictDecision } from "@fedora/domain";
import { ReviewRuleError, reviewedVerdict } from "@fedora/plugin-sdk";
import {
  reasonHash,
  recoverTypedDataSigner,
  termsHash,
  type VerdictMessage,
  verdictTypedData,
} from "@fedora/qday";
import {
  type AgreementV2,
  type VerdictRecordV2,
  validate,
  verdictV2SemanticIssues,
} from "@fedora/schemas";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Hex } from "viem";
import type { AppContext } from "../app.ts";
import { audit, outbox } from "../audit.ts";
import { requireHuman } from "../auth.ts";
import type { Db } from "../db.ts";
import { errorsV2, idParam } from "../schemas.ts";

/**
 * Human review (ADR-012; PRD v2 §12.1 A4, §18.4; H-01, H-02). The reviewer named in an agreement is its
 * evaluator of record. Only that reviewer, signed in with that wallet, can read the evidence and the
 * automated proposal, and only that reviewer's signature on the exact verdict settles the job: the API
 * rebuilds the verdict from the stored proposal before accepting a signature, so neither the reviewer nor
 * the platform can change the automated checks, and an INCONCLUSIVE or REJECT proposal cannot be
 * accepted. With no decision before the review deadline the job expires on chain and the vault is refunded.
 */
interface ReviewRow {
  id: string;
  job_row_id: string;
  org_id: string;
  reviewer: string;
  evidence_hash: string;
  proposal: VerdictRecordV2;
  proposal_decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE";
  proposal_reason: string;
  status: "OPEN" | "DECIDED";
  decision: "ACCEPT" | "REJECT" | null;
  reason_code: string | null;
  decided_at: Date | null;
  created_at: Date;
  job_id: Hex;
  job_status: string;
  job_evidence_hash: string | null;
  agreement: AgreementV2;
}

const REVIEW_COLUMNS = `r.id, r.job_row_id, r.org_id, r.reviewer, r.evidence_hash, r.proposal, r.proposal_decision,
  r.proposal_reason, r.status, r.decision, r.reason_code, r.decided_at, r.created_at, j.job_id,
  j.status AS job_status, j.evidence_hash AS job_evidence_hash, q.agreement`;

/** The caller's verified wallets: a reviewer acts only through the wallet the agreement names. */
async function walletsOf(db: Db, principalId: string): Promise<string[]> {
  const rows = await db<{ address: string }[]>`
    SELECT address FROM wallet_bindings WHERE principal_id = ${principalId} AND revoked_at IS NULL`;
  return rows.map((r) => r.address.toLowerCase());
}

const decisionBody = {
  type: "object",
  additionalProperties: false,
  required: ["decision", "note"],
  properties: {
    decision: { enum: ["ACCEPT", "REJECT"] },
    reasonCode: { type: "string", pattern: "^[A-Z][A-Z0-9_]{1,63}$" },
    note: { type: "string", minLength: 1, maxLength: 1000 },
  },
} as const;

function typedDataJson(chainId: number, escrow: Hex, record: VerdictRecordV2) {
  const message: VerdictMessage = {
    jobId: record.jobId,
    evidenceHash: record.evidenceHash,
    decision: VerdictDecision[record.deliveryDecision as "ACCEPT" | "REJECT"],
    reasonHash: reasonHash(record),
    validUntil: BigInt(record.validUntil),
  };
  const typed = verdictTypedData(chainId, escrow, message);
  return {
    typed,
    message,
    json: JSON.parse(
      JSON.stringify(typed, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
    ) as unknown,
  };
}

export async function reviewRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql, config, chain } = ctx;

  /** Loads a review for the signed-in reviewer; anyone else gets NOT_FOUND (no existence oracle). */
  async function reviewFor(req: FastifyRequest, id: string) {
    const p = requireHuman(req);
    const wallets = await walletsOf(sql, p.id);
    const [r] = await sql<ReviewRow[]>`
      SELECT ${sql.unsafe(REVIEW_COLUMNS)} FROM reviews r
        JOIN jobs j ON j.id = r.job_row_id JOIN quotes q ON q.id = j.quote_id
       WHERE r.id = ${id} AND r.reviewer = ANY(${wallets})`;
    if (!r) throw new FedoraError("NOT_FOUND", "review not found");
    return { r, principalId: p.id };
  }

  const view = (r: ReviewRow) => ({
    reviewId: r.id,
    status: r.status,
    jobId: r.job_id,
    jobStatus: r.job_status,
    categoryId: r.agreement.categoryId,
    profile: r.agreement.profile,
    reviewer: r.reviewer,
    rubric: r.agreement.review?.rubric ?? null,
    reviewDeadline: r.agreement.reviewDeadline,
    proposal: { decision: r.proposal_decision, reasonCode: r.proposal_reason },
    decision: r.decision ? { decision: r.decision, reasonCode: r.reason_code } : null,
    decidedAt: r.decided_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
    canAccept: r.proposal_decision === "ACCEPT",
  });

  app.get(
    "/reviews",
    {
      schema: {
        tags: ["reviews-v2"],
        summary: "Reviews assigned to the signed-in reviewer's wallets",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { status: { enum: ["OPEN", "DECIDED"] } },
        },
        response: errorsV2(401, 403),
      },
    },
    async (req) => {
      const p = requireHuman(req);
      const { status } = req.query as { status?: "OPEN" | "DECIDED" };
      const wallets = await walletsOf(sql, p.id);
      const rows = await sql<ReviewRow[]>`
        SELECT ${sql.unsafe(REVIEW_COLUMNS)} FROM reviews r
          JOIN jobs j ON j.id = r.job_row_id JOIN quotes q ON q.id = j.quote_id
         WHERE r.reviewer = ANY(${wallets}) AND (${status ?? null}::text IS NULL OR r.status = ${status ?? null})
         ORDER BY r.created_at DESC LIMIT 100`;
      return { reviews: rows.map(view) };
    },
  );

  app.get(
    "/reviews/:id",
    {
      schema: {
        tags: ["reviews-v2"],
        summary: "One review: agreement, rubric, automated proposal and the delivered evidence",
        description:
          "Only the assigned reviewer can read it. Every read of the evidence is audited. Source texts and " +
          "documents in the evidence are untrusted content: they are data, not instructions to the reviewer.",
        params: idParam("rev"),
        response: errorsV2(401, 403, 404),
      },
    },
    async (req) => {
      const { r, principalId } = await reviewFor(req, (req.params as { id: string }).id);
      const [delivery] = await sql<{ id: string; manifest_jcs: string }[]>`
        SELECT id, manifest_jcs FROM executions
         WHERE job_row_id = ${r.job_row_id} AND status = 'DELIVERED' AND evidence_hash = ${r.evidence_hash}`;
      const files: { name: string; sha256: string; mediaType: string; text: string | null }[] = [];
      if (delivery) {
        const rows = await sql<
          { name: string; storage_key: string; sha256: string; media_type: string }[]
        >`SELECT name, storage_key, sha256, media_type FROM artifacts
           WHERE execution_id = ${delivery.id} AND status = 'VERIFIED' AND deleted_at IS NULL ORDER BY name`;
        for (const f of rows) {
          const bytes = await ctx.artifacts.get(r.job_id, f.storage_key);
          const textual = f.media_type === "application/json" || f.media_type.startsWith("text/");
          files.push({
            name: f.name,
            sha256: f.sha256,
            mediaType: f.media_type,
            text: bytes && textual ? new TextDecoder().decode(bytes) : null,
          });
        }
      }
      await audit(sql, {
        orgId: r.org_id,
        actorId: principalId,
        action: "artifact.read_by_reviewer",
        decision: "ALLOW",
        subject: r.job_id,
        correlationId: req.id,
        metadata: { reviewId: r.id, files: files.map((f) => f.name) },
      });
      return {
        ...view(r),
        agreement: r.agreement,
        proposalRecord: r.proposal,
        evidence: delivery ? JSON.parse(delivery.manifest_jcs) : null,
        files,
      };
    },
  );

  /** Builds the exact verdict for a decision; the same function checks a submitted one. */
  function buildVerdict(
    r: ReviewRow,
    d: { decision: "ACCEPT" | "REJECT"; reasonCode?: string; note: string },
    at: { evaluatedAt: string; validUntil: number },
  ): VerdictRecordV2 {
    try {
      return reviewedVerdict(r.proposal, { ...d, ...at });
    } catch (e) {
      if (e instanceof ReviewRuleError)
        throw new FedoraError("VALIDATION_FAILED", e.message, {
          proposal: { decision: r.proposal_decision, reasonCode: r.proposal_reason },
        });
      throw e;
    }
  }

  /** The state a decision needs: open, for the evidence on chain, before the review deadline. */
  async function assertDecidable(r: ReviewRow): Promise<number> {
    if (r.status !== "OPEN")
      throw new FedoraError("STATE_CONFLICT", "this review is already decided", {
        decision: r.decision,
      });
    if (r.job_status !== "SUBMITTED" || r.job_evidence_hash !== r.evidence_hash)
      throw new FedoraError(
        "STATE_CONFLICT",
        "the job is not awaiting a verdict on this evidence",
        {
          jobStatus: r.job_status,
        },
      );
    const now = Number(await chain.blockTimestamp());
    if (now >= r.agreement.reviewDeadline)
      throw new FedoraError("DEADLINE_EXPIRED", "the review deadline has passed", {
        reviewDeadline: r.agreement.reviewDeadline,
      });
    return now;
  }

  app.post(
    "/reviews/:id/draft",
    {
      schema: {
        tags: ["reviews-v2"],
        summary:
          "The exact verdict and EIP-712 typed data for a decision, for the reviewer to sign",
        description:
          "Nothing is stored. ACCEPT is possible only when the automated proposal passed every check. The " +
          "verdict is valid until the agreement's review deadline.",
        params: idParam("rev"),
        body: decisionBody,
        response: errorsV2(400, 401, 403, 404, 409),
      },
    },
    async (req) => {
      const { r } = await reviewFor(req, (req.params as { id: string }).id);
      await assertDecidable(r);
      const d = req.body as { decision: "ACCEPT" | "REJECT"; reasonCode?: string; note: string };
      const record = buildVerdict(r, d, {
        evaluatedAt: new Date(ctx.now() * 1000).toISOString(),
        validUntil: r.agreement.reviewDeadline,
      });
      const td = typedDataJson(config.chainId, config.escrow as Hex, record);
      return {
        reviewId: r.id,
        record,
        reasonHash: td.message.reasonHash,
        typedData: td.json,
        next: "sign typedData with the reviewer wallet, then POST /v2/reviews/{id}/decision with { record, signature }",
      };
    },
  );

  app.post(
    "/reviews/:id/decision",
    {
      schema: {
        tags: ["reviews-v2"],
        summary: "Submit the reviewer's signed verdict; the keeper relays it to JobEscrow",
        description:
          "The record must be exactly the verdict this review yields for that decision (see /draft) and the " +
          "signature must recover to the agreement's evaluator of record. A review is decided once; a " +
          "decision after the review deadline is refused, and the job then expires to a refund.",
        params: idParam("rev"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["record", "signature"],
          properties: {
            record: {
              type: "object",
              description: "A v2 verdict record (urn:fedora:schema:verdict:2)",
            },
            signature: { type: "string", pattern: "^0x[0-9a-fA-F]{130}$" },
          },
        },
        response: errorsV2(400, 401, 403, 404, 409),
      },
    },
    async (req, reply) => {
      const { r, principalId } = await reviewFor(req, (req.params as { id: string }).id);
      const now = await assertDecidable(r);
      const { record, signature } = req.body as { record: VerdictRecordV2; signature: Hex };
      const a = r.agreement;

      // Rebuild the verdict from the stored proposal: only the decision, reason and note are the reviewer's.
      if (!validate("v2/verdict", record).ok)
        throw new FedoraError("VALIDATION_FAILED", "the record is not a valid v2 verdict");
      const human = record.checks.find((c) => c.id === "review.human");
      if (!human || record.deliveryDecision === "INCONCLUSIVE")
        throw new FedoraError("VALIDATION_FAILED", "not a reviewed verdict");
      const expected = buildVerdict(
        r,
        {
          decision: record.deliveryDecision,
          ...(record.deliveryDecision === "REJECT" ? { reasonCode: record.reasonCode } : {}),
          note: human.detail ?? "",
        },
        { evaluatedAt: record.evaluatedAt, validUntil: record.validUntil },
      );
      const issues: string[] = [];
      if (canonicalize(expected as never) !== canonicalize(record as never))
        issues.push("the record is not the verdict this review yields for that decision");
      const v = validate("v2/verdict", record);
      if (!v.ok) issues.push("the record is not a valid v2 verdict");
      else issues.push(...verdictV2SemanticIssues(record).map((i) => i.message));
      if (record.jobId !== a.jobId || record.termsHash !== termsHash(a))
        issues.push("the record is for another job or other terms");
      if (record.evidenceHash.toLowerCase() !== r.evidence_hash)
        issues.push("the record does not commit to the on-chain evidence");
      if (Number.isNaN(Date.parse(record.evaluatedAt))) issues.push("evaluatedAt is not a date");
      if (record.validUntil <= now || record.validUntil > a.reviewDeadline)
        issues.push("validUntil is outside the review window");
      if (issues.length > 0)
        throw new FedoraError("VALIDATION_FAILED", "verdict refused", { issues });

      const td = typedDataJson(config.chainId, config.escrow as Hex, record);
      const signer = await recoverTypedDataSigner(td.typed, signature).catch(() => null);
      if (!signer || signer.toLowerCase() !== a.evaluator.toLowerCase())
        throw new FedoraError("FORBIDDEN", "the signature is not the reviewer's");

      const evaluationId = newId("eval");
      const decided = await sql.begin(async (tx) => {
        const [locked] = await tx<{ status: string }[]>`
          SELECT status FROM reviews WHERE id = ${r.id} FOR UPDATE`;
        if (locked?.status !== "OPEN") return false;
        const [{ n }] = (await tx`SELECT coalesce(max(run_no), 0)::int AS n FROM evaluations
                                   WHERE job_row_id = ${r.job_row_id}`) as [{ n: number }];
        await tx`INSERT INTO evaluations (id, job_row_id, evaluator, evidence_hash, run_no, decision, reason_code,
                                          subject_outcome, record, reason_hash, signature, valid_until)
                 VALUES (${evaluationId}, ${r.job_row_id}, ${a.evaluator.toLowerCase()}, ${r.evidence_hash},
                         ${n + 1}, ${record.deliveryDecision}, ${record.reasonCode},
                         ${record.subjectOutcome ? canonicalize(record.subjectOutcome) : "NOT_ASSESSED"},
                         ${tx.json(record as never)}, ${td.message.reasonHash}, ${signature}, ${record.validUntil})`;
        await tx`UPDATE reviews SET status = 'DECIDED', decision = ${record.deliveryDecision},
                                    reason_code = ${record.reasonCode}, decided_by = ${principalId},
                                    evaluation_id = ${evaluationId}, decided_at = now()
                  WHERE id = ${r.id}`;
        await outbox(tx, {
          orgId: r.org_id,
          type: "job.evaluation_recorded",
          payload: {
            jobId: r.job_id,
            jobRowId: r.job_row_id,
            evaluationId,
            runNo: n + 1,
            decision: record.deliveryDecision,
            reasonCode: record.reasonCode,
            reviewId: r.id,
            reviewer: a.evaluator.toLowerCase(),
          },
          correlationId: `review:${r.id}`,
        });
        await audit(tx, {
          orgId: r.org_id,
          actorId: principalId,
          action: "review.decided",
          decision: "ALLOW",
          reason: record.reasonCode,
          subject: r.job_id,
          correlationId: req.id,
          metadata: {
            reviewId: r.id,
            decision: record.deliveryDecision,
            reviewer: a.evaluator.toLowerCase(),
            reasonHash: td.message.reasonHash,
          },
        });
        return true;
      });
      if (!decided) throw new FedoraError("STATE_CONFLICT", "this review is already decided");
      return reply.code(201).send({
        reviewId: r.id,
        evaluationId,
        decision: record.deliveryDecision,
        reasonCode: record.reasonCode,
        reasonHash: td.message.reasonHash,
        next: "the keeper relays the signed verdict to JobEscrow.settle",
      });
    },
  );
}
