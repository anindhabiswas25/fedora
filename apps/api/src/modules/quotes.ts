import { canonicalize, FedoraError, formatBaseUnits, newId, randomBytes32 } from "@fedora/domain";
import {
  type AuthorityReason,
  checkEligibility,
  checkFundingAuthority,
  type DataClass,
} from "@fedora/policy";
import {
  isCanonicalSignature,
  quoteFromAgreement,
  quoteTypedData,
  recoverTypedDataSigner,
  termsHash,
} from "@fedora/qday";
import { type Agreement, assertValidAgreement, type QuoteRequest } from "@fedora/schemas";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Address, Hex } from "viem";
import type { AppContext } from "../app.ts";
import { audit, recordDenial } from "../audit.ts";
import { requirePrincipal, requireTenant, type Tenant } from "../auth.ts";
import { loadCatalog, SLOT_HELD } from "../catalog.ts";
import type { Db } from "../db.ts";
import {
  decodeCursor,
  encodeCursor,
  errors,
  idParam,
  paginationQuery,
  ref,
  signature65,
} from "../schemas.ts";
import {
  loadPolicy,
  type DataClass as PolicyDataClass,
  v1PolicyExclusions,
} from "../tenant-policy.ts";
import type { MandateRow } from "./mandates.ts";
import type { TargetSuite } from "./targets.ts";
import { quoteViewV2 } from "./v2-jobs.ts";

const REQUIRED_ARTIFACTS = ["results.json", "manifest.json"];
const RETRY_LIMIT = 1;
const BUDGET_REASONS = new Set<AuthorityReason>([
  "ZERO_TOTAL",
  "PER_JOB_CAP_EXCEEDED",
  "TOTAL_CAP_EXCEEDED",
  "DAILY_CAP_EXCEEDED",
  "INSUFFICIENT_VAULT_BALANCE",
]);

/** Disclosed with every quote (PRD §10, §19): what the assurance does and does not cover. */
export const ASSURANCE_LIMITATIONS = [
  "ACCEPT means the contracted inspection was delivered, not that the application under test passed.",
  "The P0 evaluator is operated by Fedora; worker and evaluator independence is a disclosed trust assumption.",
  "Off-chain scope controls cannot be enforced on the provider's own servers; only approved staging/fixture targets are allowed.",
  "Fees are fixed for this agreement; gas is paid separately by the account that calls fundJob.",
];

interface QuoteRow {
  id: string;
  org_id: string;
  provider_org_id: string;
  service_version_id: string;
  target_id: string;
  job_id: Hex;
  agreement: Agreement;
  terms_hash: Hex;
  quote_expiry: Date;
  status: "PENDING_SIGNATURE" | "SIGNED" | "DECLINED";
  provider_signature: Hex | null;
  signed_at: Date | null;
  created_at: Date;
}

/** JSON-safe EIP-712 payload: uint fields as decimal strings. */
function typedDataJson(agreement: Agreement) {
  const td = quoteTypedData(agreement.chainId, quoteFromAgreement(agreement));
  return JSON.parse(JSON.stringify(td, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

function quoteView(q: QuoteRow, nowSeconds: number, qualificationId: string | null = null) {
  const a = q.agreement;
  const expired =
    q.status !== "DECLINED" && Math.floor(q.quote_expiry.getTime() / 1000) <= nowSeconds;
  const worker = BigInt(a.price.worker);
  const evaluator = BigInt(a.price.evaluator);
  const platform = BigInt(a.price.platform);
  return {
    quoteId: q.id,
    status: expired ? "EXPIRED" : q.status,
    serviceVersionId: q.service_version_id,
    targetRef: q.target_id,
    jobId: q.job_id,
    chainId: a.chainId,
    token: a.token,
    vault: a.vault,
    mandateId: a.mandateId,
    agreement: a,
    termsHash: q.terms_hash,
    typedData: typedDataJson(a),
    signature: q.provider_signature,
    totals: {
      provider: formatBaseUnits(worker),
      evaluator: formatBaseUnits(evaluator),
      platform: formatBaseUnits(platform),
      total: formatBaseUnits(worker + evaluator + platform),
    },
    recipients: { provider: a.provider, evaluator: a.evaluator, platform: a.platform },
    quoteExpiry: a.quoteExpiry,
    deliveryDeadline: a.deliveryDeadline,
    reviewDeadline: a.reviewDeadline,
    gasPayer:
      "the mandate agent or vault owner that sends fundJob; gas is not included in the fees",
    assuranceLimitations: ASSURANCE_LIMITATIONS,
    qualificationRef: qualificationId,
    createdAt: q.created_at.toISOString(),
    signedAt: q.signed_at?.toISOString() ?? null,
  };
}

const QUOTE_COLUMNS = `id, org_id, provider_org_id, service_version_id, target_id, job_id, agreement, terms_hash,
  quote_expiry, status, provider_signature, signed_at, created_at`;

/** Procurement (PRD §10, FR-04): eligibility first, then a fixed, provider-signed, expiring quote. */
/**
 * Quote routes for one schema version. /v1 is unchanged and sees v1 quotes only. Under /v2 the request and
 * read routes are the generic ones in v2-jobs.ts; signing, declining, the provider queue and prepare (the
 * shared money path) are these same handlers, restricted to v2 quotes and returning the v2 view.
 */
export async function quoteRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  version: "1.0" | "2.0" = "1.0",
) {
  const view = (q: QuoteRow, now: number, qualificationId: string | null = null) =>
    version === "1.0" ? quoteView(q, now, qualificationId) : quoteViewV2(q as never, now);
  const { sql, config, chain } = ctx;

  const deny = async (
    req: FastifyRequest,
    t: Tenant,
    code: "TARGET_NOT_APPROVED" | "NO_ELIGIBLE_SERVICE" | "BUDGET_EXCEEDED" | "FORBIDDEN",
    reasons: string[],
    subject: string,
  ): Promise<never> => {
    await recordDenial(sql, {
      orgId: t.orgId,
      actorId: t.principalId,
      action: "quote.create",
      reason: reasons.join(","),
      subject,
      correlationId: req.id,
    });
    const message = {
      TARGET_NOT_APPROVED: "target or suite is not approved for this organization",
      NO_ELIGIBLE_SERVICE: "no eligible service for this request",
      BUDGET_EXCEEDED: "the mandate does not allow this spend",
      FORBIDDEN: "the mandate does not authorize this job",
    }[code];
    throw new FedoraError(code, message, { reasons });
  };

  /** Fresh on-chain authority check (PRD §09) for the agreement's tuple, deadlines and total. */
  const chainAuthority = async (mandate: MandateRow, a: Agreement, total: bigint) => {
    const chainNow = await chain.blockTimestamp();
    const now = BigInt(Math.max(Number(chainNow), ctx.now()));
    const state = await chain.mandateState({
      vault: mandate.vault,
      mandateId: mandate.mandate_id,
      serviceHash: a.serviceVersionHash,
      provider: a.provider,
      evaluator: a.evaluator,
      now,
    });
    return checkFundingAuthority(state, {
      now,
      caller: mandate.agent_address,
      total,
      deliveryDeadline: BigInt(a.deliveryDeadline),
      reviewDeadline: BigInt(a.reviewDeadline),
    });
  };

  const loadMandateByChainId = async (db: Db, orgId: string, mandateId: string) => {
    const [m] = await db<MandateRow[]>`
      SELECT id, org_id, chain_id, vault, owner_address, mandate_id, agent_address, valid_from::text,
             valid_until::text, max_job_duration::text, total_cap::text, daily_cap::text, per_job_cap::text,
             allowed, status, row_version, synced_at
        FROM mandates WHERE org_id = ${orgId} AND chain_id = ${config.chainId} AND mandate_id = ${mandateId}`;
    return m;
  };

  if (version === "1.0") {
    app.post(
      "/quotes",
      {
        schema: {
          tags: ["procurement"],
          summary: "Request a fixed, signed quote (202; the provider signs asynchronously)",
          description:
            "Eligibility is checked first (target, suite, service version, qualification, data class, mandate " +
            "tuple, capacity, budget) and then the on-chain mandate. A denial returns a reason list and is " +
            "audited. The quote expires after QUOTE_TTL_SECONDS (120 s by default); poll GET /quotes/{id}.",
          body: ref.quoteRequest,
          response: errors(400, 401, 403, 404, 409, 422, 503),
        },
      },
      async (req, reply) => {
        const t = await requireTenant(sql, req, "quotes:create", "customer");
        const body = req.body as QuoteRequest;
        if (config.pauseNewJobs)
          await deny(req, t, "NO_ELIGIBLE_SERVICE", ["PLATFORM_PAUSED"], body.serviceVersionId);
        // Deadlines are enforced on-chain against block time, so measure them from the same clock the
        // authority check uses: if the chain runs ahead of this server, the windows still hold in full.
        const now = Math.max(Number(await chain.blockTimestamp()), ctx.now());

        const [target] = await sql<
          {
            id: string;
            revision: string;
            data_class: DataClass;
            suites: TargetSuite[];
            revoked_at: Date | null;
          }[]
        >`SELECT id, revision, data_class, suites, revoked_at FROM targets WHERE id = ${body.targetRef} AND org_id = ${t.orgId}`;
        if (!target || target.revoked_at)
          return deny(req, t, "TARGET_NOT_APPROVED", ["TARGET_NOT_APPROVED"], body.targetRef);
        const suite = target.suites.find((s) => s.suiteId === body.suiteId);
        if (!suite)
          return deny(req, t, "TARGET_NOT_APPROVED", ["SUITE_NOT_APPROVED"], body.targetRef);
        if (suite.profile !== body.requiredEvaluation) {
          return deny(req, t, "TARGET_NOT_APPROVED", ["SUITE_PROFILE_MISMATCH"], body.targetRef);
        }

        const mandate = await loadMandateByChainId(sql, t.orgId, body.mandateId);
        if (!mandate) throw new FedoraError("NOT_FOUND", "mandate not found");
        if (mandate.status !== "ACTIVE") {
          return deny(req, t, "FORBIDDEN", [`MANDATE_${mandate.status}`], mandate.id);
        }

        const [candidate] = await loadCatalog(sql, { serviceVersionId: body.serviceVersionId });
        if (!candidate)
          return deny(
            req,
            t,
            "NO_ELIGIBLE_SERVICE",
            ["SERVICE_VERSION_UNKNOWN"],
            body.serviceVersionId,
          );
        // Step 13: the tenant's policy applies to v1 quotes too (no bypass through /v1).
        const blockedByPolicy = v1PolicyExclusions(
          (await loadPolicy(sql, t.orgId)).policy,
          candidate,
          target.data_class as PolicyDataClass,
        );
        if (blockedByPolicy.length > 0)
          return deny(req, t, "FORBIDDEN", blockedByPolicy, body.serviceVersionId);
        const extraFees = config.evaluatorFee + config.platformFee;
        const approved = new Set(
          mandate.allowed
            .filter(
              (a) =>
                a.provider.toLowerCase() === candidate.payoutAddress.toLowerCase() &&
                a.evaluator.toLowerCase() === config.evaluator.toLowerCase(),
            )
            .map((a) => a.serviceVersionHash),
        );
        const eligibility = checkEligibility(candidate, {
          now,
          evaluationProfile: body.requiredEvaluation,
          dataClass: target.data_class,
          extraFees,
          maxTotal: BigInt(body.maxTotalBaseUnits),
          approvedServiceHashes: approved,
        });
        if (!eligibility.eligible) {
          const onlyBudget = eligibility.reasons.every((r) => r === "OVER_BUDGET");
          return deny(
            req,
            t,
            onlyBudget ? "BUDGET_EXCEEDED" : "NO_ELIGIBLE_SERVICE",
            eligibility.reasons,
            body.serviceVersionId,
          );
        }

        const quoteId = newId("quote");
        const agreement: Agreement = {
          type: "fedora.agreement",
          schemaVersion: "1.0",
          termsVersion: "fedora-p0-terms-1",
          chainId: config.chainId,
          token: config.token,
          vault: mandate.vault,
          mandateId: mandate.mandate_id,
          jobId: randomBytes32(),
          quoteId,
          provider: candidate.payoutAddress,
          evaluator: config.evaluator,
          platform: config.platform,
          serviceVersionHash: candidate.serviceVersionHash,
          targetRef: target.id,
          testSuiteHash: suite.suiteHash as Agreement["testSuiteHash"],
          revision: target.revision as Agreement["revision"],
          scope: { allowedActions: ["approved_test"], production: false },
          requiredArtifacts: REQUIRED_ARTIFACTS,
          evaluationProfile: body.requiredEvaluation,
          retryLimit: RETRY_LIMIT,
          price: {
            worker: formatBaseUnits(candidate.priceBaseUnits),
            evaluator: formatBaseUnits(config.evaluatorFee),
            platform: formatBaseUnits(config.platformFee),
          },
          refundPolicy: "refund-less-completed-reject-evaluation",
          dataPolicy: { class: target.data_class, retentionDays: candidate.manifest.retentionDays },
          quoteExpiry: now + config.quoteTtlSeconds,
          deliveryDeadline: now + config.deliveryWindowSeconds,
          reviewDeadline: now + config.reviewWindowSeconds,
          commitmentSalt: randomBytes32(),
        };
        assertValidAgreement(agreement);
        const total = candidate.priceBaseUnits + extraFees;

        const authority = await chainAuthority(mandate, agreement, total);
        if (authority.length > 0) {
          const budget = authority.every((r) => BUDGET_REASONS.has(r));
          return deny(req, t, budget ? "BUDGET_EXCEEDED" : "FORBIDDEN", authority, mandate.id);
        }

        const th = termsHash(agreement);
        const row = await sql
          .begin(async (tx) => {
            // Capacity is re-checked under a per-version lock so concurrent requests cannot oversubscribe.
            await tx`SELECT pg_advisory_xact_lock(hashtext(${candidate.serviceVersionId}))`;
            const [{ n }] = (await tx`SELECT count(*)::int AS n FROM quotes qt
                                    WHERE qt.service_version_id = ${candidate.serviceVersionId}
                                      AND ${tx.unsafe(SLOT_HELD)}`) as [{ n: number }];
            if (n >= candidate.maxConcurrency) {
              throw new FedoraError("NO_ELIGIBLE_SERVICE", "no eligible service for this request", {
                reasons: ["AT_CAPACITY"],
              });
            }
            const [inserted] = await tx<QuoteRow[]>`
          INSERT INTO quotes (id, org_id, provider_org_id, service_version_id, target_id, mandate_row_id, requested_by,
                              job_id, agreement, agreement_jcs, terms_hash, worker_fee, evaluator_fee, platform_fee,
                              quote_expiry, status)
          VALUES (${quoteId}, ${t.orgId}, ${candidate.orgId}, ${candidate.serviceVersionId}, ${target.id}, ${mandate.id},
                  ${t.principalId}, ${agreement.jobId}, ${tx.json(agreement as never)}, ${canonicalize(agreement)}, ${th},
                  ${agreement.price.worker}, ${agreement.price.evaluator}, ${agreement.price.platform},
                  ${new Date(agreement.quoteExpiry * 1000)}, 'PENDING_SIGNATURE')
          RETURNING ${tx.unsafe(QUOTE_COLUMNS)}`;
            await audit(tx, {
              orgId: t.orgId,
              actorId: t.principalId,
              action: "quote.create",
              decision: "ALLOW",
              subject: quoteId,
              correlationId: req.id,
              metadata: {
                jobId: agreement.jobId,
                termsHash: th,
                serviceVersionId: candidate.serviceVersionId,
                total: total.toString(),
              },
            });
            return inserted!;
          })
          .catch(async (e) => {
            if (e instanceof FedoraError && e.code === "NO_ELIGIBLE_SERVICE") {
              await deny(req, t, "NO_ELIGIBLE_SERVICE", ["AT_CAPACITY"], body.serviceVersionId);
            }
            throw e;
          });
        reply.header("location", `/v1/quotes/${quoteId}`);
        return reply.code(202).send(quoteView(row, now, candidate.qualificationId));
      },
    );

    app.get(
      "/quotes/:id",
      {
        schema: {
          tags: ["procurement"],
          summary: "Read a quote (buyer or quoted provider)",
          params: idParam("quote"),
          response: errors(401, 404),
        },
      },
      async (req) => {
        const p = requirePrincipal(req);
        const { id } = req.params as { id: string };
        const [q] = await sql<QuoteRow[]>`
        SELECT ${sql.unsafe(QUOTE_COLUMNS)} FROM quotes q
         WHERE q.id = ${id} AND q.schema_version = '1.0'
           AND (q.org_id = ${p.orgId ?? ""} OR q.provider_org_id = ${p.orgId ?? ""}
                OR EXISTS (SELECT 1 FROM memberships m WHERE m.principal_id = ${p.id}
                            AND m.org_id IN (q.org_id, q.provider_org_id)))`;
        if (!q) throw new FedoraError("NOT_FOUND", "quote not found");
        return quoteView(q, ctx.now());
      },
    );
  }

  app.get(
    "/provider/quotes",
    {
      schema: {
        tags: ["provider"],
        summary: "Quotes waiting for this provider's signature (oldest first)",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { ...paginationQuery },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "provider:quotes:sign", "provider");
      const q = req.query as { cursor?: string; limit: number };
      const after = decodeCursor(q.cursor) ?? "";
      const rows = await sql<QuoteRow[]>`
        SELECT ${sql.unsafe(QUOTE_COLUMNS)} FROM quotes
         WHERE provider_org_id = ${t.orgId} AND status = 'PENDING_SIGNATURE' AND quote_expiry > now() AND id > ${after}
           AND schema_version = ${version}
         ORDER BY id LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      const now = ctx.now();
      return {
        data: page.map((r) => view(r, now)),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.post(
    "/quotes/:id/signature",
    {
      schema: {
        tags: ["provider"],
        summary:
          "Submit the provider's EIP-712 Quote signature (signer must be the payout address)",
        params: idParam("quote"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["signature"],
          properties: { signature: signature65 },
        },
        response: errors(400, 401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "provider:quotes:sign", "provider");
      const { id } = req.params as { id: string };
      const { signature } = req.body as { signature: Hex };
      const row = await sql.begin(async (tx) => {
        const [q] = await tx<QuoteRow[]>`SELECT ${tx.unsafe(QUOTE_COLUMNS)} FROM quotes
                                          WHERE id = ${id} AND provider_org_id = ${t.orgId}
                                            AND schema_version = ${version} FOR UPDATE`;
        if (!q) throw new FedoraError("NOT_FOUND", "quote not found");
        if (q.status !== "PENDING_SIGNATURE") {
          throw new FedoraError("STATE_CONFLICT", `quote is ${q.status}`, { status: q.status });
        }
        if (Math.floor(q.quote_expiry.getTime() / 1000) <= ctx.now()) {
          throw new FedoraError("QUOTE_EXPIRED", "quote expired before it was signed");
        }
        if (!isCanonicalSignature(signature))
          throw new FedoraError("VALIDATION_FAILED", "non-canonical signature");
        const a = q.agreement;
        if (termsHash(a) !== q.terms_hash)
          throw new FedoraError("INTERNAL_ERROR", "stored terms do not hash");
        let signer: Address;
        try {
          signer = await recoverTypedDataSigner(
            quoteTypedData(a.chainId, quoteFromAgreement(a)),
            signature,
          );
        } catch {
          throw new FedoraError("VALIDATION_FAILED", "signature does not recover");
        }
        if (signer.toLowerCase() !== a.provider.toLowerCase()) {
          throw new FedoraError("VALIDATION_FAILED", "signature is not from the quoted provider", {
            expected: a.provider,
          });
        }
        const [sv] = await tx<
          { status: string }[]
        >`SELECT status FROM service_versions WHERE id = ${q.service_version_id}`;
        if (sv?.status !== "ACTIVE") {
          throw new FedoraError("STATE_CONFLICT", "service version is no longer active", {
            status: sv?.status,
          });
        }
        const [updated] = await tx<QuoteRow[]>`
          UPDATE quotes SET status = 'SIGNED', provider_signature = ${signature.toLowerCase()}, signed_at = now(),
                            row_version = row_version + 1
           WHERE id = ${id} RETURNING ${tx.unsafe(QUOTE_COLUMNS)}`;
        await audit(tx, {
          orgId: q.org_id,
          actorId: t.principalId,
          action: "quote.signed",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
          metadata: { jobId: q.job_id, signer: signer.toLowerCase() },
        });
        return updated!;
      });
      return view(row, ctx.now());
    },
  );

  app.post(
    "/quotes/:id/decline",
    {
      schema: {
        tags: ["provider"],
        summary: "Decline an unsigned quote",
        params: idParam("quote"),
        response: errors(401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "provider:quotes:sign", "provider");
      const { id } = req.params as { id: string };
      const [q] = await sql<QuoteRow[]>`
        UPDATE quotes SET status = 'DECLINED', row_version = row_version + 1
         WHERE id = ${id} AND provider_org_id = ${t.orgId} AND status = 'PENDING_SIGNATURE'
           AND schema_version = ${version}
        RETURNING ${sql.unsafe(QUOTE_COLUMNS)}`;
      if (!q) {
        const [exists] =
          await sql`SELECT status FROM quotes WHERE id = ${id} AND provider_org_id = ${t.orgId} AND schema_version = ${version}`;
        if (!exists) throw new FedoraError("NOT_FOUND", "quote not found");
        throw new FedoraError("STATE_CONFLICT", "quote is not awaiting a signature");
      }
      await audit(sql, {
        orgId: q.org_id,
        actorId: t.principalId,
        action: "quote.declined",
        decision: "INFO",
        subject: id,
        correlationId: req.id,
      });
      return view(q, ctx.now());
    },
  );

  app.post(
    "/jobs/prepare",
    {
      schema: {
        tags: ["procurement"],
        summary: "Prepare the fundJob transaction for a signed, unexpired quote",
        description:
          "Returns calldata for FedoraVault.fundJob. The mandate agent or the vault owner signs and sends it. " +
          "A job is never treated as funded because a transaction hash exists; Step 5 confirms it from chain events.",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["quoteId", "mandateId"],
          properties: {
            quoteId: { type: "string", pattern: "^quote_[A-Za-z0-9]{1,64}$" },
            mandateId: ref.bytes32,
          },
        },
        response: errors(400, 401, 403, 404, 409, 422, 503),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "jobs:prepare", "customer");
      const { quoteId, mandateId } = req.body as { quoteId: string; mandateId: Hex };
      if (config.pauseNewJobs) {
        await recordDenial(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "job.prepare",
          reason: "PLATFORM_PAUSED",
          subject: quoteId,
          correlationId: req.id,
        });
        throw new FedoraError(
          "NO_ELIGIBLE_SERVICE",
          "new jobs are paused by the platform operator",
          {
            reasons: ["PLATFORM_PAUSED"],
          },
        );
      }
      const [q] = await sql<QuoteRow[]>`SELECT ${sql.unsafe(QUOTE_COLUMNS)} FROM quotes
                                         WHERE id = ${quoteId} AND org_id = ${t.orgId}
                                           AND schema_version = ${version}`;
      if (!q) throw new FedoraError("NOT_FOUND", "quote not found");
      const a = q.agreement;
      if (a.mandateId !== mandateId) {
        throw new FedoraError("VALIDATION_FAILED", "mandateId does not match the quote");
      }
      if (Math.floor(q.quote_expiry.getTime() / 1000) <= ctx.now()) {
        throw new FedoraError("QUOTE_EXPIRED", "quote expired; request a new one");
      }
      if (q.status !== "SIGNED" || !q.provider_signature) {
        throw new FedoraError("STATE_CONFLICT", "quote is not signed yet", { status: q.status });
      }
      const mandate = await loadMandateByChainId(sql, t.orgId, mandateId);
      if (!mandate || mandate.status !== "ACTIVE") {
        await recordDenial(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "job.prepare",
          reason: `MANDATE_${mandate?.status ?? "NOT_FOUND"}`,
          subject: quoteId,
          correlationId: req.id,
        });
        throw new FedoraError("FORBIDDEN", "the mandate does not authorize this job");
      }
      const total = BigInt(a.price.worker) + BigInt(a.price.evaluator) + BigInt(a.price.platform);
      const authority = await chainAuthority(mandate, a, total);
      if (authority.length > 0) {
        await recordDenial(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "job.prepare",
          reason: authority.join(","),
          subject: quoteId,
          correlationId: req.id,
        });
        const budget = authority.every((r) => BUDGET_REASONS.has(r));
        throw new FedoraError(
          budget ? "BUDGET_EXCEEDED" : "FORBIDDEN",
          "the mandate does not allow this job now",
          {
            reasons: authority,
          },
        );
      }
      await audit(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "job.prepare",
        decision: "ALLOW",
        subject: quoteId,
        correlationId: req.id,
        metadata: { jobId: q.job_id },
      });
      return {
        quoteId,
        jobId: q.job_id,
        allowedSenders: [mandate.agent_address, mandate.owner_address],
        transaction: chain.fundJobTx(quoteFromAgreement(a), q.provider_signature),
        quoteExpiry: a.quoteExpiry,
      };
    },
  );
}
