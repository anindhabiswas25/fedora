import {
  canonicalize,
  type ErrorCode,
  FedoraError,
  formatBaseUnits,
  isHireableStatus,
  newId,
  randomBytes32,
} from "@fedora/domain";
import { type ProfilePlugin, payloadIssues, sameProfile } from "@fedora/plugin-sdk";
import { checkFundingAuthority, type DataClass } from "@fedora/policy";
import { quoteFromAgreement, quoteTypedData, termsHash } from "@fedora/qday";
import {
  type AgreementV2,
  type AssuranceMode,
  assertValidAgreementV2,
  type CategoryDefinition,
  type Intent,
  type ProfileRef,
  type ProfileVersionDocument,
  type ServiceManifestV2,
} from "@fedora/schemas";
import type { FastifyInstance } from "fastify";
import type { Address, Hex } from "viem";
import type { AppContext } from "../app.ts";
import { audit, recordDenial } from "../audit.ts";
import { requirePrincipal, requireTenant, type Tenant } from "../auth.ts";
import { SLOT_HELD } from "../catalog.ts";
import { unknownCategory } from "../catalog-registry.ts";
import type { Db } from "../db.ts";
import { INPUT_AUTHORIZERS } from "../profile-hooks.ts";
import { decodeCursor, encodeCursor, errorsV2, idParam, paginationQuery } from "../schemas.ts";
import {
  dataClassAllowed,
  loadPolicy,
  type DataClass as PolicyDataClass,
  policyExclusions,
} from "../tenant-policy.ts";
import type { MandateRow } from "./mandates.ts";
import {
  type EvaluatorRow,
  evaluatorConflicts,
  loadEvaluator,
  reserveLeaseUnit,
} from "./v2-network.ts";
import { loadVersions, notHireableReason, type VersionRow } from "./v2-registry.ts";
import { missingSealed, sealedRefs } from "./v2-sealed.ts";

const DATA_ORDER: Record<DataClass, number> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3,
};
const RETRY_LIMIT = 1;
/** Seconds a provider needs beyond its declared runtime to lease, upload and submit. */
const DELIVERY_SLACK_SECONDS = 60;

/** Disclosed with every v2 quote: what the assurance covers and what it does not. */
export const ASSURANCE_LIMITATIONS_V2 = [
  "ACCEPT means the agreed work was delivered and passed the profile's checks; the subject outcome is reported separately.",
  "The evaluator is operated by Fedora and runs only the reviewed profile version named in the agreement.",
  "Fees are fixed for this agreement; gas is paid separately by the account that calls fundJob.",
  "Testnet only: tokens have no value.",
];

interface Candidate {
  v: VersionRow;
  profile: ProfileRef;
  plugin: ProfilePlugin<never>;
  total: bigint;
}

interface Excluded {
  serviceVersionId: string;
  reasons: string[];
}

interface Resolution {
  category: CategoryDefinition;
  dataClass: DataClass;
  eligible: Candidate[];
  excluded: Excluded[];
  rankedBy: "price";
  notes: string[];
}

/**
 * Deterministic intent normalization (PRD v2 §9; no LLM): category, capabilities, profile and policy are
 * resolved from registry records and reviewed code. Every service that is not eligible is listed with its
 * reasons; nothing ambiguous is guessed (CLARIFICATION_REQUIRED).
 */
async function resolveIntent(ctx: AppContext, t: Tenant, intent: Intent): Promise<Resolution> {
  const { sql, config } = ctx;
  // Step 13: the tenant's own policy and private-catalog visibility apply before anything else.
  const { policy: tenantPolicy } = await loadPolicy(sql, t.orgId);
  if (!dataClassAllowed(tenantPolicy, intent.dataClass as PolicyDataClass))
    throw new FedoraError("FORBIDDEN", "the tenant policy does not allow this data class", {
      reasons: ["TENANT_POLICY_DATA_CLASS"],
    });
  let categoryId = intent.categoryId;
  if (!categoryId) {
    const rows = await sql<{ category_id: string }[]>`
      SELECT category_id FROM category_capabilities WHERE capability_id = ANY(${intent.requiredCapabilities})
       GROUP BY category_id HAVING count(*) = ${intent.requiredCapabilities.length} ORDER BY category_id`;
    if (rows.length !== 1)
      throw new FedoraError("CLARIFICATION_REQUIRED", "name the category for these capabilities", {
        capabilities: intent.requiredCapabilities,
        categories: rows.map((r) => r.category_id),
      });
    categoryId = rows[0]!.category_id;
  }
  const [cat] = await sql<{ definition: CategoryDefinition; status: string }[]>`
    SELECT definition, status FROM categories WHERE category_id = ${categoryId}`;
  if (!cat) throw unknownCategory(categoryId);
  const known = new Set(cat.definition.capabilities.map((c) => c.capabilityId));
  const unknown = intent.requiredCapabilities.filter((c) => !known.has(c));
  if (unknown.length > 0)
    throw new FedoraError("VALIDATION_FAILED", `not capabilities of ${categoryId}`, {
      capabilities: unknown,
    });
  if (tenantPolicy.allowedCategories && !tenantPolicy.allowedCategories.includes(categoryId))
    throw new FedoraError("FORBIDDEN", "the tenant policy does not allow this category", {
      reasons: ["TENANT_POLICY_CATEGORY"],
    });
  if (!isHireableStatus(cat.status as never))
    throw new FedoraError("SERVICE_NOT_QUALIFIED", `category ${categoryId} is ${cat.status}`, {
      categoryId,
      categoryStatus: cat.status,
    });

  const now = ctx.now();
  const maxTotal = BigInt(intent.maxTotalBaseUnits);
  const fees = config.evaluatorFee + config.platformFee;
  const required = new Set<AssuranceMode>(intent.requiredAssuranceModes ?? []);
  const eligible: Candidate[] = [];
  const excluded: Excluded[] = [];
  for (const v of await loadVersions(ctx.sql, {
    categoryId,
    activeOnly: true,
    viewer: [t.orgId],
  })) {
    const reasons: string[] = [];
    const why = notHireableReason(v, now);
    if (why) reasons.push(`NOT_HIREABLE: ${why}`);
    if (intent.serviceVersionId && v.id !== intent.serviceVersionId) continue;
    if (v.schema_version !== "2.0") reasons.push("V1_SERVICE: quote it on /v1/quotes");
    const m = v.manifest as unknown as ServiceManifestV2;
    if (!intent.requiredCapabilities.every((c) => v.capabilities.includes(c)))
      reasons.push("CAPABILITY_MISSING");
    // The profile: a pinned, reviewed version this process can evaluate, meeting the assurance asked for.
    let chosen: { profile: ProfileRef; plugin: ProfilePlugin<never> } | null = null;
    for (const p of v.profiles) {
      if (p.version === null || p.hash === null) continue;
      const ref = { id: p.id, version: p.version, hash: p.hash } as ProfileRef;
      if (intent.requiredProfileId && p.id !== intent.requiredProfileId) continue;
      const plugin = ctx.profiles.get(ref);
      if (!plugin) continue;
      if (![...required].every((mode) => plugin.descriptor.assuranceModes.includes(mode))) continue;
      chosen = { profile: ref, plugin };
      break;
    }
    if (!chosen && v.schema_version === "2.0")
      reasons.push(required.size > 0 ? "ASSURANCE_NOT_MET" : "PROFILE_NOT_ENABLED");
    if (v.schema_version === "2.0") {
      if (DATA_ORDER[intent.dataClass] > DATA_ORDER[m.dataPolicy.maxClass])
        reasons.push("DATA_CLASS_EXCEEDED");
      // G-06: sensitive input never goes to an external runtime (PRD v2 §15), decided before any transfer.
      if (m.runtime.tier === "external" && intent.dataClass !== "public")
        reasons.push("DATA_SCOPE_DENIED");
      if (intent.maxDurationSeconds < m.limits.maxRuntimeSeconds + DELIVERY_SLACK_SECONDS)
        reasons.push("DURATION_TOO_SHORT");
    }
    const total = BigInt(v.price_base_units) + fees;
    if (total > maxTotal) reasons.push("OVER_BUDGET");
    if (chosen) {
      const input = payloadIssues(chosen.plugin.schemas.input, intent.input);
      if (input.length > 0) reasons.push(`INPUT_INVALID: ${input.join("; ")}`);
      const acc = payloadIssues(chosen.plugin.schemas.acceptance, intent.acceptance ?? {});
      if (acc.length > 0) reasons.push(`ACCEPTANCE_INVALID: ${acc.join("; ")}`);
      // ADR-012 (H-01): a profile that settles only on human review is never quoted without a reviewer.
      const policy = chosen.plugin.descriptor.review;
      if (policy === "required" && !intent.review) reasons.push("REVIEW_REQUIRED");
      if (!policy && intent.review) reasons.push("REVIEW_NOT_SUPPORTED");
    }
    if (chosen) reasons.push(...policyExclusions(tenantPolicy, v, chosen.profile.id));
    if (reasons.length > 0 || !chosen) excluded.push({ serviceVersionId: v.id, reasons });
    else eligible.push({ v, ...chosen, total });
  }
  if (intent.serviceVersionId && !eligible.length && !excluded.length)
    excluded.push({
      serviceVersionId: intent.serviceVersionId,
      reasons: ["NOT_IN_CATEGORY_OR_NOT_ACTIVE"],
    });
  eligible.sort((a, b) =>
    a.total === b.total ? a.v.id.localeCompare(b.v.id) : a.total < b.total ? -1 : 1,
  );
  const notes =
    intent.selectionPreference && intent.selectionPreference !== "price"
      ? [`ranking by ${intent.selectionPreference} is not measured yet; ranked by price`]
      : [];
  return {
    category: cat.definition,
    dataClass: intent.dataClass,
    eligible,
    excluded,
    rankedBy: "price",
    notes,
  };
}

const candidateView = (c: Candidate) => ({
  serviceVersionId: c.v.id,
  version: c.v.version,
  provider: { id: c.v.provider_id, name: c.v.display_name, firstParty: c.v.first_party },
  profile: c.profile,
  assuranceModes: c.plugin.descriptor.assuranceModes,
  runtimeTier: c.v.runtime_tier,
  riskTier: c.v.risk_tier,
  priceBaseUnits: c.v.price_base_units,
  totalBaseUnits: c.total.toString(),
});

/** Maps the first exclusion reason of an explicitly requested service to the public error. */
function denialFor(reasons: string[]): {
  code:
    | "DATA_SCOPE_DENIED"
    | "FORBIDDEN"
    | "BUDGET_EXCEEDED"
    | "PROFILE_NOT_ENABLED"
    | "SERVICE_NOT_QUALIFIED"
    | "NO_ELIGIBLE_SERVICE"
    | "VALIDATION_FAILED";
  message: string;
} {
  if (reasons.some((r) => r.startsWith("TENANT_POLICY")))
    return { code: "FORBIDDEN", message: "the tenant policy does not allow this service" };
  if (reasons.includes("DATA_SCOPE_DENIED"))
    return {
      code: "DATA_SCOPE_DENIED",
      message: "this data class may not be sent to an external runtime",
    };
  if (reasons.some((r) => r.startsWith("INPUT_INVALID") || r.startsWith("ACCEPTANCE_INVALID")))
    return { code: "VALIDATION_FAILED", message: "input does not match the profile's schema" };
  if (reasons.includes("REVIEW_REQUIRED"))
    return {
      code: "VALIDATION_FAILED",
      message:
        "this profile settles only on an agreed human reviewer's decision; name one in review",
    };
  if (reasons.includes("REVIEW_NOT_SUPPORTED"))
    return { code: "VALIDATION_FAILED", message: "this profile has no human review" };
  if (reasons.some((r) => r.startsWith("NOT_HIREABLE")))
    return { code: "SERVICE_NOT_QUALIFIED", message: "the service version is not hireable" };
  if (reasons.includes("PROFILE_NOT_ENABLED") || reasons.includes("ASSURANCE_NOT_MET"))
    return { code: "PROFILE_NOT_ENABLED", message: "no enabled profile meets the request" };
  if (reasons.length === 1 && reasons[0] === "OVER_BUDGET")
    return { code: "BUDGET_EXCEEDED", message: "the price exceeds maxTotalBaseUnits" };
  return { code: "NO_ELIGIBLE_SERVICE", message: "no eligible service for this request" };
}

function typedDataJson(a: AgreementV2) {
  const td = quoteTypedData(a.chainId, quoteFromAgreement(a));
  return JSON.parse(JSON.stringify(td, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
}

interface QuoteRowV2 {
  id: string;
  service_version_id: string;
  job_id: Hex;
  agreement: AgreementV2;
  terms_hash: Hex;
  quote_expiry: Date;
  status: "PENDING_SIGNATURE" | "SIGNED" | "DECLINED";
  provider_signature: Hex | null;
  created_at: Date;
}

export function quoteViewV2(q: QuoteRowV2, nowSeconds: number) {
  const a = q.agreement;
  const expired =
    q.status !== "DECLINED" && Math.floor(q.quote_expiry.getTime() / 1000) <= nowSeconds;
  const w = BigInt(a.price.worker);
  const e = BigInt(a.price.evaluator);
  const p = BigInt(a.price.platform);
  return {
    quoteId: q.id,
    schemaVersion: "2.0",
    status: expired ? "EXPIRED" : q.status,
    serviceVersionId: q.service_version_id,
    jobId: q.job_id,
    categoryId: a.categoryId,
    capability: a.capability,
    profile: a.profile,
    agreement: a,
    termsHash: q.terms_hash,
    typedData: typedDataJson(a),
    signature: q.provider_signature,
    totals: {
      provider: formatBaseUnits(w),
      evaluator: formatBaseUnits(e),
      platform: formatBaseUnits(p),
      total: formatBaseUnits(w + e + p),
    },
    quoteExpiry: a.quoteExpiry,
    deliveryDeadline: a.deliveryDeadline,
    reviewDeadline: a.reviewDeadline,
    next: "the provider signs at POST /v2/quotes/{id}/signature; then POST /v2/jobs/prepare and fundJob",
    assuranceLimitations: ASSURANCE_LIMITATIONS_V2,
    createdAt: q.created_at.toISOString(),
  };
}

/**
 * Why `reviewer` may not review a job for this provider (empty: eligible). ADR-012: the reviewer is the
 * evaluator of record, so it must be a human's verified wallet, not the platform's automated evaluator,
 * not the provider's payout address and not a wallet of anyone in the provider's organization.
 */
export async function reviewerConflicts(
  db: Db,
  reviewer: string,
  providerPayout: string,
  providerOrgId: string,
  config: { evaluator: string; platform: string },
): Promise<string[]> {
  const r = reviewer.toLowerCase();
  const reasons: string[] = [];
  if (r === config.evaluator.toLowerCase() || r === config.platform.toLowerCase())
    reasons.push("REVIEWER_IS_PLATFORM_KEY");
  if (r === providerPayout.toLowerCase()) reasons.push("REVIEWER_IS_PROVIDER");
  const bound = await db<{ principal_id: string; kind: string }[]>`
    SELECT w.principal_id, p.kind FROM wallet_bindings w JOIN principals p ON p.id = w.principal_id
     WHERE w.address = ${r} AND w.revoked_at IS NULL`;
  if (bound.length === 0 || bound.some((b) => b.kind !== "human"))
    reasons.push("REVIEWER_NOT_VERIFIED");
  const [member] = await db`
    SELECT 1 FROM memberships m WHERE m.org_id = ${providerOrgId}
       AND m.principal_id = ANY(${bound.map((b) => b.principal_id)})`;
  if (member) reasons.push("REVIEWER_IN_PROVIDER_ORG");
  return reasons;
}

/**
 * Creates a fixed v2 quote for a buyer's intent: normalization, eligibility, the profile's input
 * authorization, review terms, the mandate tuple and on-chain authority, then the quote row (202 flow).
 * Shared by POST /v2/quotes, schedules and workflow steps, so every path applies exactly the same policy.
 * Every refusal is audited and thrown as a FedoraError.
 */
export async function createQuoteV2(
  ctx: AppContext,
  t: Tenant,
  intent: Intent,
  correlationId: string,
): Promise<{ row: QuoteRowV2; now: number; quoteId: string }> {
  const { sql, config, chain } = ctx;
  const deny = async (
    tt: Tenant,
    code: ErrorCode,
    message: string,
    details: Record<string, unknown>,
    subject: string,
  ): Promise<never> => {
    await recordDenial(sql, {
      orgId: tt.orgId,
      actorId: tt.principalId,
      action: "quote.create",
      reason: String(code),
      subject,
      correlationId,
    });
    throw new FedoraError(code, message, details);
  };
  const subject = intent.serviceVersionId ?? intent.categoryId ?? "intent";
  if (config.pauseNewJobs)
    await deny(
      t,
      "NO_ELIGIBLE_SERVICE",
      "new jobs are paused",
      { reasons: ["PLATFORM_PAUSED"] },
      subject,
    );
  const r = await resolveIntent(ctx, t, intent).catch(async (e) => {
    if (e instanceof FedoraError)
      await recordDenial(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "quote.create",
        reason: e.code,
        subject,
        correlationId,
      });
    throw e;
  });
  const pick = r.eligible[0];
  if (!pick) {
    const named = intent.serviceVersionId
      ? r.excluded.find((x) => x.serviceVersionId === intent.serviceVersionId)
      : undefined;
    const d = denialFor(named?.reasons ?? []);
    return deny(t, d.code, d.message, { excluded: r.excluded }, subject);
  }
  const v = pick.v;
  const m = v.manifest as unknown as ServiceManifestV2;

  // Sealed evaluation inputs the agreement will reference must belong to this buyer (ADR-011).
  const missing = await missingSealed(sql, t.orgId, sealedRefs(intent.input));
  if (missing.length > 0)
    return deny(
      t,
      "VALIDATION_FAILED",
      "a sealed input is not stored for this organization",
      { missing },
      subject,
    );

  // Profile-specific authorization of the input (e.g. an approved target), then G-06 on the real class.
  const hook = INPUT_AUTHORIZERS[pick.profile.id];
  const auth = hook
    ? await hook(sql, t.orgId, intent.input)
    : { ok: true as const, targetId: null, dataClass: null };
  if (!auth.ok)
    return deny(
      t,
      auth.code,
      "the input is not approved for this organization",
      { reasons: auth.reasons },
      subject,
    );
  const dataClass =
    auth.dataClass && DATA_ORDER[auth.dataClass] > DATA_ORDER[intent.dataClass]
      ? auth.dataClass
      : intent.dataClass;
  if (m.runtime.tier === "external" && dataClass !== "public")
    return deny(
      t,
      "DATA_SCOPE_DENIED",
      "this data class may not be sent to an external runtime",
      { dataClass },
      v.id,
    );
  if (DATA_ORDER[dataClass] > DATA_ORDER[m.dataPolicy.maxClass])
    return deny(
      t,
      "DATA_SCOPE_DENIED",
      "the service does not accept this data class",
      { dataClass },
      v.id,
    );

  // ADR-012: the reviewer becomes the evaluator of record. It must be a verified wallet, must not be
  // the platform's automated evaluator, and must have no tie to the provider.
  let evaluator = (intent.review?.reviewer.toLowerCase() ?? config.evaluator) as Address;
  // Step 15 (E-04, SEC-03): a chosen external evaluator must be active, have capacity, support the
  // profile and have no tie to the provider. Selection happens before funding.
  let external: EvaluatorRow | null = null;
  if (intent.evaluatorId) {
    if (intent.review)
      throw new FedoraError(
        "VALIDATION_FAILED",
        "choose either a human reviewer or an evaluator, not both",
      );
    external = await loadEvaluator(sql, intent.evaluatorId);
    if (!external)
      return deny(t, "FORBIDDEN", "unknown evaluator", { reasons: ["EVALUATOR_UNKNOWN"] }, subject);
    const conflicts = await evaluatorConflicts(sql, external, {
      providerOrgId: v.org_id,
      payout: v.payout_address,
      profileId: pick.profile.id,
    });
    if (conflicts.length > 0)
      return deny(
        t,
        "FORBIDDEN",
        "the evaluator cannot evaluate this job",
        { reasons: conflicts },
        subject,
      );
    evaluator = external.address as Address;
  }
  if (intent.review) {
    const conflicts = await reviewerConflicts(sql, evaluator, v.payout_address, v.org_id, config);
    if (conflicts.length > 0)
      return deny(
        t,
        "FORBIDDEN",
        "the reviewer cannot review this service",
        { reasons: conflicts },
        subject,
      );
  }

  const [mandate] = await sql<MandateRow[]>`
    SELECT id, org_id, chain_id, vault, owner_address, mandate_id, agent_address, valid_from::text,
           valid_until::text, max_job_duration::text, total_cap::text, daily_cap::text, per_job_cap::text,
           allowed, status, row_version, synced_at
      FROM mandates WHERE org_id = ${t.orgId} AND chain_id = ${config.chainId} AND mandate_id = ${intent.mandateId}`;
  if (!mandate) throw new FedoraError("NOT_FOUND", "mandate not found");
  if (mandate.status !== "ACTIVE")
    return deny(
      t,
      "FORBIDDEN",
      "the mandate does not authorize this job",
      { reasons: [`MANDATE_${mandate.status}`] },
      mandate.id,
    );
  const approved = mandate.allowed.some(
    (a) =>
      a.serviceVersionHash.toLowerCase() === v.service_version_hash.toLowerCase() &&
      a.provider.toLowerCase() === v.payout_address.toLowerCase() &&
      a.evaluator.toLowerCase() === evaluator.toLowerCase(),
  );
  if (!approved)
    return deny(
      t,
      "FORBIDDEN",
      "the mandate does not authorize this job",
      { reasons: ["TUPLE_NOT_APPROVED"] },
      mandate.id,
    );

  const now = Math.max(Number(await chain.blockTimestamp()), ctx.now());
  const window = Math.min(config.deliveryWindowSeconds, intent.maxDurationSeconds);
  const quoteId = newId("quote");
  const capability = intent.requiredCapabilities[0] ?? v.capabilities[0]!;
  const doc = pick.plugin.descriptor as ProfileVersionDocument;
  const agreement: AgreementV2 = {
    type: "fedora.agreement",
    schemaVersion: "2.0",
    termsVersion: "fedora-v2-terms-1",
    settlementMode: "fixed-job-v1",
    chainId: config.chainId,
    token: config.token,
    vault: mandate.vault,
    mandateId: mandate.mandate_id,
    jobId: randomBytes32(),
    quoteId,
    provider: v.payout_address as Address,
    evaluator,
    platform: config.platform,
    serviceVersionHash: v.service_version_hash as Hex,
    categoryId: r.category.categoryId,
    capability,
    profile: pick.profile,
    input: intent.input,
    acceptance: intent.acceptance ?? {},
    outputSchemaRef: doc.schemas.output,
    requiredArtifacts: [...doc.requiredArtifacts],
    scope: { allowedOperations: [...doc.allowedOperations], production: false },
    riskTier: m.riskTier,
    runtimeTier: m.runtime.tier,
    retryLimit: RETRY_LIMIT,
    price: {
      worker: formatBaseUnits(BigInt(v.price_base_units)),
      evaluator: formatBaseUnits(config.evaluatorFee),
      platform: formatBaseUnits(config.platformFee),
    },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: dataClass, retentionDays: m.dataPolicy.retentionDays },
    quoteExpiry: now + config.quoteTtlSeconds,
    deliveryDeadline: now + window,
    reviewDeadline: now + window + (config.reviewWindowSeconds - config.deliveryWindowSeconds),
    commitmentSalt: randomBytes32(),
    ...(intent.review
      ? {
          review: {
            mode: "a4-human-review" as const,
            reviewer: evaluator,
            rubric: intent.review.rubric,
            onNoDecision: "expire-refund" as const,
          },
        }
      : {}),
  };
  assertValidAgreementV2(agreement);
  if (!sameProfile(agreement.profile, pick.profile)) throw new Error("profile drift while quoting");

  const chainNow = BigInt(now);
  const state = await chain.mandateState({
    vault: mandate.vault,
    mandateId: mandate.mandate_id,
    serviceHash: agreement.serviceVersionHash,
    provider: agreement.provider,
    evaluator: agreement.evaluator,
    now: chainNow,
  });
  const authority = checkFundingAuthority(state, {
    now: chainNow,
    caller: mandate.agent_address,
    total: pick.total,
    deliveryDeadline: BigInt(agreement.deliveryDeadline),
    reviewDeadline: BigInt(agreement.reviewDeadline),
  });
  if (authority.length > 0)
    return deny(
      t,
      "FORBIDDEN",
      "the mandate does not authorize this job",
      { reasons: authority },
      mandate.id,
    );

  const th = termsHash(agreement);
  const row = await sql
    .begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${v.id}))`;
      if (external) {
        // Capacity is re-checked under a per-evaluator lock, so two quotes cannot both take its last slot.
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`evaluator:${external.address}`}))`;
        const again = await evaluatorConflicts(tx, external, {
          providerOrgId: v.org_id,
          payout: v.payout_address,
          profileId: pick.profile.id,
        });
        if (again.length > 0)
          throw new FedoraError("FORBIDDEN", "the evaluator cannot evaluate this job", {
            reasons: again,
          });
      }
      const [{ n }] = (await tx`SELECT count(*)::int AS n FROM quotes qt
                              WHERE qt.service_version_id = ${v.id} AND ${tx.unsafe(SLOT_HELD)}`) as [
        { n: number },
      ];
      if (n >= m.limits.maxConcurrency)
        throw new FedoraError("NO_ELIGIBLE_SERVICE", "no eligible service for this request", {
          reasons: ["AT_CAPACITY"],
        });
      const [inserted] = await tx<QuoteRowV2[]>`
      INSERT INTO quotes (id, org_id, provider_org_id, service_version_id, target_id, mandate_row_id, requested_by,
                          job_id, agreement, agreement_jcs, terms_hash, worker_fee, evaluator_fee, platform_fee,
                          quote_expiry, status, schema_version, intent)
      VALUES (${quoteId}, ${t.orgId}, ${v.org_id}, ${v.id}, ${auth.targetId}, ${mandate.id}, ${t.principalId},
              ${agreement.jobId}, ${tx.json(agreement as never)}, ${canonicalize(agreement)}, ${th},
              ${agreement.price.worker}, ${agreement.price.evaluator}, ${agreement.price.platform},
              ${new Date(agreement.quoteExpiry * 1000)}, 'PENDING_SIGNATURE', '2.0', ${tx.json(intent as never)})
      RETURNING id, service_version_id, job_id, agreement, terms_hash, quote_expiry, status, provider_signature, created_at`;
      // L-01: one unit of the lease, reserved atomically with the quote (the lease row is locked).
      if (intent.leaseId)
        await reserveLeaseUnit(tx, {
          leaseId: intent.leaseId,
          buyerOrgId: t.orgId,
          serviceVersionId: v.id,
          quoteId,
          now,
        });
      await audit(tx, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "quote.create",
        decision: "ALLOW",
        subject: quoteId,
        correlationId,
        metadata: {
          schemaVersion: "2.0",
          jobId: agreement.jobId,
          termsHash: th,
          serviceVersionId: v.id,
          categoryId: agreement.categoryId,
          profile: `${agreement.profile.id}@${agreement.profile.version}`,
          total: pick.total.toString(),
        },
      });
      return inserted!;
    })
    .catch(async (e) => {
      // A refusal inside the transaction (capacity, evaluator, lease) leaves no quote; it is audited.
      if (e instanceof FedoraError)
        await recordDenial(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "quote.create",
          reason: String((e.details as { reasons?: string[] } | undefined)?.reasons?.[0] ?? e.code),
          subject,
          correlationId,
        });
      throw e;
    });
  return { row, now, quoteId };
}

/** Generic procurement (PRD v2 §9–§11): intents, v2 quotes and receipts for any enabled category. */
export async function jobsV2Routes(app: FastifyInstance, ctx: AppContext) {
  const { sql } = ctx;

  app.post(
    "/intents/normalize",
    {
      schema: {
        tags: ["procurement-v2"],
        summary:
          "Resolve an intent to a category, profile and the eligible services (no quote, no transfer)",
        body: { $ref: "urn:fedora:schema:intent:2" },
        response: errorsV2(400, 401, 403, 422),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:create", "customer");
      const intent = req.body as Intent;
      const r = await resolveIntent(ctx, t, intent);
      return {
        categoryId: r.category.categoryId,
        capabilities: intent.requiredCapabilities,
        dataClass: r.dataClass,
        rankedBy: r.rankedBy,
        notes: r.notes,
        eligible: r.eligible.map(candidateView),
        excluded: r.excluded,
      };
    },
  );

  app.post(
    "/quotes",
    {
      schema: {
        tags: ["procurement-v2"],
        summary:
          "Request a fixed, provider-signed quote from an intent (202; the provider signs asynchronously)",
        description:
          "The intent is normalized first; an explicitly named service that is not eligible is refused with its " +
          "reason (for example DATA_SCOPE_DENIED). Then the profile's own input authorization, the mandate tuple " +
          "and the on-chain mandate are checked. Every refusal is audited and nothing is sent to any provider.",
        body: { $ref: "urn:fedora:schema:intent:2" },
        response: errorsV2(400, 401, 403, 404, 409, 422, 503),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "quotes:create", "customer");
      const intent = req.body as Intent;
      const { row, now, quoteId } = await createQuoteV2(ctx, t, intent, req.id);
      reply.header("location", `/v2/quotes/${quoteId}`);
      return reply.code(202).send(quoteViewV2(row, now));
    },
  );

  app.get(
    "/quotes",
    {
      schema: {
        tags: ["procurement-v2"],
        summary: "The buyer organization's v2 quotes, newest first",
        description:
          "EXPIRED is derived exactly as on GET /quotes/{id}: an undeclined quote past its expiry. Filtering " +
          "by PENDING_SIGNATURE or SIGNED therefore returns unexpired quotes only.",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            ...paginationQuery,
            status: { enum: ["PENDING_SIGNATURE", "SIGNED", "DECLINED", "EXPIRED"] },
            categoryId: { type: "string", pattern: "^[a-z][a-z0-9_.-]{0,63}$" },
          },
        },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const q = req.query as {
        cursor?: string;
        limit: number;
        status?: "PENDING_SIGNATURE" | "SIGNED" | "DECLINED" | "EXPIRED";
        categoryId?: string;
      };
      const before = decodeCursor(q.cursor);
      // The same clock as the view, so a filter never disagrees with the status it returns.
      const now = ctx.now();
      const byStatus =
        q.status === "EXPIRED"
          ? sql`AND status <> 'DECLINED' AND quote_expiry <= to_timestamp(${now})`
          : q.status === "DECLINED"
            ? sql`AND status = 'DECLINED'`
            : q.status
              ? sql`AND status = ${q.status} AND quote_expiry > to_timestamp(${now})`
              : sql``;
      const rows = await sql<QuoteRowV2[]>`
        SELECT id, service_version_id, job_id, agreement, terms_hash, quote_expiry, status,
               provider_signature, created_at
          FROM quotes
         WHERE org_id = ${t.orgId} AND schema_version = '2.0' ${byStatus}
               ${q.categoryId ? sql`AND agreement->>'categoryId' = ${q.categoryId}` : sql``}
               ${before ? sql`AND id < ${before}` : sql``}
         ORDER BY id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map((r) => quoteViewV2(r, now)),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.get(
    "/quotes/:id",
    {
      schema: {
        tags: ["procurement-v2"],
        summary: "Read a v2 quote (buyer or provider)",
        params: idParam("quote"),
        response: errorsV2(401, 404),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const { id } = req.params as { id: string };
      const [q] = await sql<(QuoteRowV2 & { org_id: string; provider_org_id: string })[]>`
        SELECT id, org_id, provider_org_id, service_version_id, job_id, agreement, terms_hash, quote_expiry, status,
               provider_signature, created_at
          FROM quotes q
         WHERE q.id = ${id} AND q.schema_version = '2.0'
           AND (q.org_id = ${p.orgId ?? ""} OR q.provider_org_id = ${p.orgId ?? ""}
                OR EXISTS (SELECT 1 FROM memberships m WHERE m.principal_id = ${p.id}
                             AND m.org_id IN (q.org_id, q.provider_org_id)))`;
      if (!q) throw new FedoraError("NOT_FOUND", "quote not found");
      return quoteViewV2(q, ctx.now());
    },
  );
}
