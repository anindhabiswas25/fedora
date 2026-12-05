import { createHash, randomBytes } from "node:crypto";
import { FedoraError, ulid } from "@fedora/domain";
import {
  deliveryTypedData,
  evidenceHash,
  isCanonicalSignature,
  recoverTypedDataSigner,
  termsHash,
} from "@fedora/qday";
import {
  type Agreement,
  agreementSemanticIssues,
  evidenceSemanticIssues,
  validate,
} from "@fedora/schemas";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Hex } from "viem";
import type { AppContext } from "../app.ts";
import { ALLOWED_MEDIA_TYPES, artifactNameIssue, MAX_ARTIFACTS_PER_ATTEMPT } from "../artifacts.ts";
import { audit } from "../audit.ts";
import { requireTenant } from "../auth.ts";
import type { Db } from "../db.ts";
import { errors, idParam, signature65 } from "../schemas.ts";

/**
 * Qualification trials (PRD §07, §19): how the platform measures a THIRD-PARTY worker. The qualification
 * runner creates one trial per provider-run gold-case trial: an unfunded agreement naming the provider's
 * own address and service version, against a fixture the runner hosts. The provider leases it on the same
 * outbound channel as paid work (scope provider:jobs), runs it with its own worker and delivers the
 * evidence inline, signed with the EIP-712 Delivery type. Nothing is funded or submitted on chain.
 *
 * A trial is leased once. If the worker refuses, crashes or misses the deadline, that is what the runner
 * records: a trial is never retried into a better result.
 */
const MAX_TRIAL_EVIDENCE_BYTES = 160 * 1024; // the inline body must stay under the API body limit

const hashToken = (t: string) => createHash("sha256").update(t).digest();

interface TrialRow {
  id: string;
  qualification_id: string;
  provider_org_id: string;
  case_id: string;
  trial_no: number;
  agreement: Agreement;
  terms_hash: string;
  target_base_url: string;
  delivery_deadline: string;
  status: "PENDING" | "LEASED" | "DELIVERED" | "REFUSED" | "EXPIRED";
  attempt_id: string | null;
  lease_until: Date | null;
  refusal: string[] | null;
  manifest: unknown;
  files: Record<string, string> | null;
  evidence_hash: string | null;
  delivery_signature: string | null;
}

const leaseHeader = {
  type: "object",
  required: ["fedora-lease"],
  properties: { "fedora-lease": { type: "string", minLength: 20, maxLength: 100 } },
} as const;

const reasonsSchema = {
  type: "array",
  minItems: 1,
  maxItems: 10,
  items: { type: "string", pattern: "^[A-Z][A-Z0-9_]{1,63}$" },
} as const;

export async function qualificationTrialRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql, config } = ctx;

  /** Open trials whose delivery deadline has passed are closed as EXPIRED (the worker did not deliver). */
  const expireStale = (db: Db) =>
    db`UPDATE qualification_trials SET status = 'EXPIRED', completed_at = now()
        WHERE status IN ('PENDING', 'LEASED') AND delivery_deadline <= ${ctx.now()}`;

  /** The caller's leased trial, from the lease token. */
  const withLease = async (db: Db, req: FastifyRequest, orgId: string): Promise<TrialRow> => {
    const { id } = req.params as { id: string };
    const token = req.headers["fedora-lease"] as string;
    await expireStale(db);
    const [t] = await db<TrialRow[]>`
      SELECT * FROM qualification_trials
       WHERE id = ${id} AND provider_org_id = ${orgId} AND lease_token_hash = ${hashToken(token)}
       FOR UPDATE`;
    if (!t) throw new FedoraError("NOT_FOUND", "trial not found for this lease");
    if (t.status !== "LEASED")
      throw new FedoraError("STATE_CONFLICT", `trial is ${t.status}`, { status: t.status });
    return t;
  };

  app.post(
    "/qualifications/:id/trials",
    {
      schema: {
        tags: ["registry"],
        summary: "Create a qualification trial for a third-party worker (platform runner only)",
        description:
          "The agreement must name the service version's own payout address and hash and this chain. It is " +
          "never funded; the provider leases it with POST /provider/trials/lease.",
        params: idParam("qual"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["caseId", "trialNo", "agreement", "targetBaseUrl"],
          properties: {
            caseId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
            trialNo: { type: "integer", minimum: 1, maximum: 10 },
            agreement: { type: "object" },
            targetBaseUrl: { type: "string", pattern: "^https?://", maxLength: 300 },
          },
        },
        response: errors(400, 401, 403, 404, 409, 422),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "qualifications:record", "platform");
      const { id } = req.params as { id: string };
      const body = req.body as {
        caseId: string;
        trialNo: number;
        agreement: unknown;
        targetBaseUrl: string;
      };
      const parsed = validate("agreement", body.agreement);
      if (!parsed.ok)
        throw new FedoraError("VALIDATION_FAILED", "agreement does not match the schema", {
          issues: parsed.issues,
        });
      const a = parsed.value;
      const semantic = agreementSemanticIssues(a);
      if (semantic.length > 0)
        throw new FedoraError("VALIDATION_FAILED", "agreement is inconsistent", {
          issues: semantic,
        });
      const created = await sql.begin(async (tx) => {
        const [q] = await tx<
          {
            org_id: string;
            status: string;
            payout_address: string;
            service_version_hash: string;
          }[]
        >`
          SELECT q.org_id, q.status, sv.payout_address, sv.service_version_hash
            FROM qualifications q JOIN service_versions sv ON sv.id = q.service_version_id
           WHERE q.id = ${id} FOR UPDATE OF q`;
        if (!q) throw new FedoraError("NOT_FOUND", "qualification not found");
        if (q.status !== "QUALIFYING")
          throw new FedoraError("STATE_CONFLICT", `qualification is ${q.status}`);
        const problems: string[] = [];
        if (a.provider.toLowerCase() !== q.payout_address) problems.push("provider");
        if (a.serviceVersionHash.toLowerCase() !== q.service_version_hash)
          problems.push("serviceVersionHash");
        if (a.chainId !== config.chainId) problems.push("chainId");
        if (a.deliveryDeadline <= ctx.now()) problems.push("deliveryDeadline");
        const [funded] = await tx`SELECT 1 FROM jobs WHERE job_id = ${a.jobId.toLowerCase()}`;
        if (funded) problems.push("jobId");
        if (problems.length > 0)
          throw new FedoraError("VALIDATION_FAILED", "agreement does not fit this qualification", {
            problems,
          });
        const trialId = `trial_${ulid()}`;
        await tx`
          INSERT INTO qualification_trials (id, qualification_id, provider_org_id, case_id, trial_no, agreement,
                                            terms_hash, target_base_url, delivery_deadline, status)
          VALUES (${trialId}, ${id}, ${q.org_id}, ${body.caseId}, ${body.trialNo}, ${tx.json(a as never)},
                  ${termsHash(a)}, ${body.targetBaseUrl}, ${a.deliveryDeadline}, 'PENDING')
          ON CONFLICT (qualification_id, case_id, trial_no) DO NOTHING`;
        const [row] = await tx<{ id: string }[]>`
          SELECT id FROM qualification_trials
           WHERE qualification_id = ${id} AND case_id = ${body.caseId} AND trial_no = ${body.trialNo}`;
        if (row?.id !== trialId)
          throw new FedoraError("STATE_CONFLICT", "this trial was already created", {
            trialId: row?.id,
          });
        await audit(tx, {
          orgId: q.org_id,
          actorId: t.principalId,
          action: "qualification.trial_created",
          decision: "INFO",
          subject: trialId,
          correlationId: req.id,
          metadata: { qualificationId: id, caseId: body.caseId, trialNo: body.trialNo },
        });
        return { id: trialId, status: "PENDING" };
      });
      // Sent after the commit, so the caller can read the trial at once.
      return reply.code(201).send(created);
    },
  );

  app.get(
    "/qualification-trials/:id",
    {
      schema: {
        tags: ["registry"],
        summary: "A trial's outcome and inline evidence (platform runner only)",
        params: idParam("trial"),
        response: errors(401, 403, 404),
      },
    },
    async (req) => {
      await requireTenant(sql, req, "qualifications:record", "platform");
      const { id } = req.params as { id: string };
      await expireStale(sql);
      const [t] = await sql<TrialRow[]>`SELECT * FROM qualification_trials WHERE id = ${id}`;
      if (!t) throw new FedoraError("NOT_FOUND", "trial not found");
      return {
        id: t.id,
        qualificationId: t.qualification_id,
        caseId: t.case_id,
        trialNo: t.trial_no,
        status: t.status,
        attemptId: t.attempt_id,
        refusal: t.refusal,
        manifest: t.manifest,
        files: t.files,
        evidenceHash: t.evidence_hash,
        deliverySignature: t.delivery_signature,
        deliveryDeadline: Number(t.delivery_deadline),
      };
    },
  );

  app.post(
    "/provider/trials/lease",
    {
      schema: {
        tags: ["execution"],
        summary: "Lease the next qualification trial (unfunded; run it exactly like a job)",
        description:
          "Returns 204 when none is waiting. A trial is leased once, until its delivery deadline. Its agreement " +
          "is never funded: do not look for it on chain and do not submit it. Deliver the evidence inline.",
        response: errors(401, 403),
      },
    },
    async (req, reply) => {
      const tenant = await requireTenant(sql, req, "provider:jobs", "provider");
      const leased = await sql.begin(async (tx) => {
        await expireStale(tx);
        const [t] = await tx<TrialRow[]>`
          SELECT * FROM qualification_trials
           WHERE provider_org_id = ${tenant.orgId} AND status = 'PENDING'
           ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (!t) return null;
        const token = randomBytes(32).toString("base64url");
        const attemptId = `attempt_${ulid()}`;
        const until = new Date(Number(t.delivery_deadline) * 1000);
        await tx`UPDATE qualification_trials SET status = 'LEASED', attempt_id = ${attemptId},
                        lease_token_hash = ${hashToken(token)}, lease_until = ${until}
                  WHERE id = ${t.id}`;
        await audit(tx, {
          orgId: tenant.orgId,
          actorId: tenant.principalId,
          action: "qualification.trial_leased",
          decision: "ALLOW",
          subject: t.id,
          correlationId: req.id,
          metadata: { qualificationId: t.qualification_id, attemptId },
        });
        return {
          trialId: t.id,
          qualificationId: t.qualification_id,
          attemptId,
          leaseToken: token,
          deliveryDeadline: Number(t.delivery_deadline),
          termsHash: t.terms_hash,
          agreement: t.agreement,
          target: { baseUrl: t.target_base_url, revision: t.agreement.revision },
          chain: { chainId: config.chainId, escrow: config.escrow },
        };
      });
      if (!leased) return reply.code(204).send();
      return leased;
    },
  );

  app.post(
    "/provider/trials/:id/refuse",
    {
      schema: {
        tags: ["execution"],
        summary: "Refuse a leased qualification trial (no work done)",
        params: idParam("trial"),
        headers: leaseHeader,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["reasons"],
          properties: { reasons: reasonsSchema },
        },
        response: errors(400, 401, 403, 404, 409),
      },
    },
    async (req) => {
      const tenant = await requireTenant(sql, req, "provider:jobs", "provider");
      const { reasons } = req.body as { reasons: string[] };
      return sql.begin(async (tx) => {
        const t = await withLease(tx, req, tenant.orgId);
        await tx`UPDATE qualification_trials SET status = 'REFUSED', refusal = ${reasons}, completed_at = now()
                  WHERE id = ${t.id}`;
        await audit(tx, {
          orgId: tenant.orgId,
          actorId: tenant.principalId,
          action: "qualification.trial_refused",
          decision: "INFO",
          reason: reasons.join(","),
          subject: t.id,
          correlationId: req.id,
        });
        return { trialId: t.id, status: "REFUSED" };
      });
    },
  );

  app.post(
    "/provider/trials/:id/delivery",
    {
      schema: {
        tags: ["execution"],
        summary: "Deliver a trial's evidence inline, with an EIP-712 Delivery signature",
        description:
          `Files are base64, ${MAX_TRIAL_EVIDENCE_BYTES} bytes in all at most, and must be exactly the files the ` +
          "manifest lists. The signature must recover to the agreement's provider address.",
        params: idParam("trial"),
        headers: leaseHeader,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["manifest", "files", "deliverySignature"],
          properties: {
            manifest: { type: "object" },
            files: {
              type: "object",
              maxProperties: MAX_ARTIFACTS_PER_ATTEMPT,
              additionalProperties: { type: "string", maxLength: 220_000 },
            },
            deliverySignature: signature65,
          },
        },
        response: errors(400, 401, 403, 404, 409, 422),
      },
    },
    async (req) => {
      const tenant = await requireTenant(sql, req, "provider:jobs", "provider");
      const body = req.body as {
        manifest: unknown;
        files: Record<string, string>;
        deliverySignature: Hex;
      };
      const parsed = validate("evidence-manifest", body.manifest);
      if (!parsed.ok)
        throw new FedoraError("VALIDATION_FAILED", "evidence manifest does not match the schema", {
          issues: parsed.issues,
        });
      const m = parsed.value;
      const semantic = evidenceSemanticIssues(m);
      if (semantic.length > 0)
        throw new FedoraError("VALIDATION_FAILED", "evidence manifest is inconsistent", {
          issues: semantic,
        });
      return sql.begin(async (tx) => {
        const t = await withLease(tx, req, tenant.orgId);
        const a = t.agreement;
        const problems: string[] = [];
        if (m.jobId.toLowerCase() !== a.jobId.toLowerCase()) problems.push("jobId");
        if (m.termsHash.toLowerCase() !== t.terms_hash) problems.push("termsHash");
        if (m.attemptId !== t.attempt_id) problems.push("attemptId");
        const listed = new Set(m.files.map((f) => f.name));
        for (const name of Object.keys(body.files))
          if (!listed.has(name)) problems.push(`${name}: not in the manifest`);
        let total = 0;
        for (const f of m.files) {
          const nameIssue = artifactNameIssue(f.name);
          if (nameIssue) problems.push(`${f.name}: ${nameIssue}`);
          if (f.mediaType && !ALLOWED_MEDIA_TYPES.has(f.mediaType))
            problems.push(`${f.name}: REFUSED_MEDIA_TYPE`);
          const b64 = body.files[f.name];
          if (b64 === undefined) {
            problems.push(`${f.name}: not delivered`);
            continue;
          }
          const bytes = Buffer.from(b64, "base64");
          total += bytes.length;
          const sha = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
          if (bytes.toString("base64") !== b64) problems.push(`${f.name}: not canonical base64`);
          else if (sha !== f.sha256 || bytes.length !== f.bytes)
            problems.push(`${f.name}: hash or size differs`);
        }
        if (total > MAX_TRIAL_EVIDENCE_BYTES) problems.push("evidence too large");
        for (const name of a.requiredArtifacts)
          if (!listed.has(name)) problems.push(`${name}: required artifact missing`);
        if (problems.length > 0)
          throw new FedoraError("EVIDENCE_MISMATCH", "delivery does not match the trial", {
            problems,
          });
        const eh = evidenceHash(m);
        const typed = deliveryTypedData(config.chainId, config.escrow, {
          jobId: a.jobId as Hex,
          termsHash: t.terms_hash as Hex,
          evidenceHash: eh,
        });
        const signer = isCanonicalSignature(body.deliverySignature)
          ? await recoverTypedDataSigner(typed, body.deliverySignature).catch(() => null)
          : null;
        if (signer?.toLowerCase() !== a.provider.toLowerCase())
          throw new FedoraError("VALIDATION_FAILED", "delivery signature is not from the provider");
        await tx`UPDATE qualification_trials
                    SET status = 'DELIVERED', manifest = ${tx.json(m as never)}, files = ${tx.json(body.files)},
                        evidence_hash = ${eh}, delivery_signature = ${body.deliverySignature},
                        completed_at = now()
                  WHERE id = ${t.id}`;
        await audit(tx, {
          orgId: tenant.orgId,
          actorId: tenant.principalId,
          action: "qualification.trial_delivered",
          decision: "INFO",
          subject: t.id,
          correlationId: req.id,
          metadata: { evidenceHash: eh, files: m.files.length },
        });
        return { trialId: t.id, status: "DELIVERED", evidenceHash: eh };
      });
    },
  );
}
