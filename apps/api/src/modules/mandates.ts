import { FedoraError, newId, randomBytes32 } from "@fedora/domain";
import { checkEligibility } from "@fedora/policy";
import type { FastifyInstance } from "fastify";
import type { Address, Hex } from "viem";
import type { AppContext } from "../app.ts";
import { audit } from "../audit.ts";
import { requireTenant } from "../auth.ts";
import { loadCatalog } from "../catalog.ts";
import type { TxRequest } from "../chain.ts";
import { decodeCursor, encodeCursor, errors, idParam, paginationQuery, ref } from "../schemas.ts";
import { loadPolicy, policyExclusions, v1PolicyExclusions } from "../tenant-policy.ts";
import { reviewerConflicts } from "./v2-jobs.ts";
import { evaluatorConflicts, loadEvaluator } from "./v2-network.ts";
import { loadVersions, notHireableReason } from "./v2-registry.ts";

export interface AllowedTuple {
  serviceVersionId: string;
  serviceVersionHash: Hex;
  provider: Address;
  evaluator: Address;
}

export interface MandateRow {
  id: string;
  org_id: string;
  chain_id: number;
  vault: Address;
  owner_address: Address;
  mandate_id: Hex;
  agent_address: Address;
  valid_from: string;
  valid_until: string;
  max_job_duration: string;
  total_cap: string;
  daily_cap: string;
  per_job_cap: string;
  allowed: AllowedTuple[];
  status: "PREPARED" | "ACTIVE" | "REVOKED";
  row_version: number;
  synced_at: Date | null;
}

export function mandateView(m: MandateRow) {
  return {
    id: m.id,
    status: m.status,
    chainId: m.chain_id,
    vault: m.vault,
    ownerAddress: m.owner_address,
    mandateId: m.mandate_id,
    agentAddress: m.agent_address,
    validFrom: Number(m.valid_from),
    validUntil: Number(m.valid_until),
    maxJobDuration: Number(m.max_job_duration),
    totalCap: m.total_cap,
    dailyCap: m.daily_cap,
    perJobCap: m.per_job_cap,
    allowed: m.allowed,
    syncedAt: m.synced_at?.toISOString() ?? null,
  };
}

const MANDATE_COLUMNS = `id, org_id, chain_id, vault, owner_address, mandate_id, agent_address, valid_from::text,
  valid_until::text, max_job_duration::text, total_cap::text, daily_cap::text, per_job_cap::text, allowed, status,
  row_version, synced_at`;

/**
 * Mandates (PRD §09, FR-05). The backend prepares typed transactions; the owner signs them with their
 * own wallet. A mandate becomes ACTIVE here only after `sync` reads matching on-chain state, so the
 * backend can never claim authority the vault does not have.
 */
export async function mandateRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql, config, chain } = ctx;

  const load = async (orgId: string, id: string) => {
    const [m] = await sql<MandateRow[]>`SELECT ${sql.unsafe(MANDATE_COLUMNS)} FROM mandates
                                         WHERE id = ${id} AND org_id = ${orgId}`;
    if (!m) throw new FedoraError("NOT_FOUND", "mandate not found");
    return m;
  };

  app.get(
    "/mandates",
    {
      schema: {
        tags: ["authority"],
        summary: "Mandates of the caller's organization, newest first",
        description:
          "Each row is the API's record, as of its last sync with the chain (syncedAt). Use POST " +
          "/mandates/{id}/sync to re-read one from the vault before relying on it.",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            ...paginationQuery,
            status: { enum: ["PREPARED", "ACTIVE", "REVOKED"] },
          },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const q = req.query as { cursor?: string; limit: number; status?: MandateRow["status"] };
      const before = decodeCursor(q.cursor);
      const rows = await sql<MandateRow[]>`
        SELECT ${sql.unsafe(MANDATE_COLUMNS)} FROM mandates
         WHERE org_id = ${t.orgId} ${q.status ? sql`AND status = ${q.status}` : sql``}
               ${before ? sql`AND id < ${before}` : sql``}
         ORDER BY id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map(mandateView),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.post(
    "/mandates/prepare",
    {
      schema: {
        tags: ["authority"],
        summary: "Prepare the owner-signed transactions that create a capped mandate",
        description:
          "Returns unsigned transactions in order: createVault (if needed), optional approve + deposit, " +
          "createMandate, then one setAllowed per approved service version. Sign them with the owner wallet, " +
          "then call POST /mandates/{id}/sync.",
        body: {
          type: "object",
          additionalProperties: false,
          required: [
            "ownerAddress",
            "agentAddress",
            "validUntil",
            "maxJobDuration",
            "totalCap",
            "dailyCap",
            "perJobCap",
            "allowedServiceVersionIds",
          ],
          properties: {
            ownerAddress: ref.address,
            agentAddress: ref.address,
            validFrom: { type: "integer", minimum: 0, description: "Unix seconds; default now" },
            validUntil: { type: "integer", minimum: 1, description: "Unix seconds, exclusive" },
            maxJobDuration: { type: "integer", minimum: 1, maximum: 86_400 },
            totalCap: ref.baseUnits,
            dailyCap: ref.baseUnits,
            perJobCap: ref.baseUnits,
            depositBaseUnits: ref.baseUnits,
            allowedServiceVersionIds: {
              type: "array",
              minItems: 1,
              maxItems: 20,
              uniqueItems: true,
              items: { type: "string", pattern: "^sv_[A-Za-z0-9_]{1,64}$" },
            },
            reviewers: {
              type: "array",
              maxItems: 4,
              uniqueItems: true,
              items: ref.address,
              description:
                "Human reviewers (ADR-012) also approved as evaluator of record for each v2 service version " +
                "that offers human review. Each must be a verified wallet with no tie to the provider.",
            },
            evaluatorIds: {
              type: "array",
              maxItems: 4,
              uniqueItems: true,
              items: { type: "string", pattern: "^evr_[0-9A-HJKMNP-TV-Z]{26}$" },
              description:
                "External evaluators (Step 15) also approved for each v2 service version they may evaluate: " +
                "active, supporting its profile and with no tie to its provider.",
            },
          },
        },
        response: errors(400, 401, 403, 422, 503),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "mandates:write", "customer");
      const b = req.body as {
        ownerAddress: Address;
        agentAddress: Address;
        validFrom?: number;
        validUntil: number;
        maxJobDuration: number;
        totalCap: string;
        dailyCap: string;
        perJobCap: string;
        depositBaseUnits?: string;
        allowedServiceVersionIds: string[];
        reviewers?: Address[];
        evaluatorIds?: string[];
      };
      const owner = b.ownerAddress.toLowerCase() as Address;
      const agent = b.agentAddress.toLowerCase() as Address;
      const now = ctx.now();
      // The vault compares validFrom with block time, which can trail the API's clock: by default the
      // mandate starts at the earlier of the two, so a funding sent right after it never reverts with
      // OutsideValidityWindow. Starting a few seconds early grants nothing; caps and validUntil are unchanged.
      const chainNow = Number(await chain.blockTimestamp().catch(() => BigInt(now)));
      const validFrom = b.validFrom ?? Math.min(now, chainNow);
      const [totalCap, dailyCap, perJobCap] = [
        BigInt(b.totalCap),
        BigInt(b.dailyCap),
        BigInt(b.perJobCap),
      ];
      const issues: string[] = [];
      if (!(perJobCap > 0n && perJobCap <= dailyCap && dailyCap <= totalCap))
        issues.push("caps must satisfy 0 < perJobCap <= dailyCap <= totalCap");
      if (!(b.validUntil > validFrom && b.validUntil > now))
        issues.push("validUntil must be in the future");
      if (b.maxJobDuration < config.reviewWindowSeconds)
        issues.push(
          `maxJobDuration must be at least the review window (${config.reviewWindowSeconds} s)`,
        );
      if (issues.length > 0)
        throw new FedoraError("VALIDATION_FAILED", "invalid mandate", { issues });

      // The owner wallet must be a verified binding of an owner/admin of this organization.
      const [binding] = await sql`
        SELECT 1 FROM wallet_bindings w JOIN memberships m ON m.principal_id = w.principal_id
         WHERE w.address = ${owner} AND w.revoked_at IS NULL AND m.org_id = ${t.orgId}
           AND m.role IN ('owner', 'admin')`;
      if (!binding) {
        throw new FedoraError(
          "FORBIDDEN",
          "ownerAddress is not a verified wallet of an owner or admin of this organization",
        );
      }

      const { policy } = await loadPolicy(sql, t.orgId);
      const allowed: AllowedTuple[] = [];
      for (const svId of b.allowedServiceVersionIds) {
        const [c] = await loadCatalog(sql, { serviceVersionId: svId });
        if (!c) {
          // A v2 version (any category): approvable only while hireable (PRD v2 M-02).
          const [v] = await loadVersions(sql, { id: svId, viewer: [t.orgId] });
          const why =
            v && v.schema_version === "2.0" ? notHireableReason(v, now) : "SERVICE_NOT_ACTIVE";
          const blocked = v ? policyExclusions(policy, v, null) : [];
          if (blocked.length > 0)
            throw new FedoraError(
              "FORBIDDEN",
              "the tenant policy does not allow this service version",
              {
                serviceVersionId: svId,
                reasons: blocked,
              },
            );
          if (!v || why !== null) {
            throw new FedoraError("NO_ELIGIBLE_SERVICE", "a service version cannot be approved", {
              serviceVersionId: svId,
              reasons: [why ?? "SERVICE_NOT_ACTIVE"],
            });
          }
          allowed.push({
            serviceVersionId: svId,
            serviceVersionHash: v.service_version_hash as Hex,
            provider: v.payout_address as Address,
            evaluator: config.evaluator,
          });
          // ADR-012: each reviewer as evaluator of record, for versions whose profile has human review.
          const reviewable = v.profiles.some(
            (p) =>
              p.version !== null &&
              p.hash !== null &&
              ctx.profiles.get({ id: p.id, version: p.version, hash: p.hash } as never)?.descriptor
                .review !== undefined,
          );
          for (const reviewer of b.reviewers ?? []) {
            if (!reviewable) continue;
            const conflicts = await reviewerConflicts(
              sql,
              reviewer,
              v.payout_address,
              v.org_id,
              config,
            );
            if (conflicts.length > 0)
              throw new FedoraError("FORBIDDEN", "a reviewer cannot review this service", {
                serviceVersionId: svId,
                reviewer,
                reasons: conflicts,
              });
            allowed.push({
              serviceVersionId: svId,
              serviceVersionHash: v.service_version_hash as Hex,
              provider: v.payout_address as Address,
              evaluator: reviewer.toLowerCase() as Address,
            });
          }
          // Step 15 (E-04, SEC-03): external evaluators, conflict-checked against this version.
          for (const evaluatorId of b.evaluatorIds ?? []) {
            const ev = await loadEvaluator(sql, evaluatorId);
            if (!ev) throw new FedoraError("NOT_FOUND", "evaluator not found", { evaluatorId });
            const profileId = v.profiles[0]?.id ?? "";
            const conflicts = await evaluatorConflicts(sql, ev, {
              providerOrgId: v.org_id,
              payout: v.payout_address,
              profileId,
            });
            if (conflicts.length > 0)
              throw new FedoraError("FORBIDDEN", "an evaluator cannot evaluate this service", {
                serviceVersionId: svId,
                evaluatorId,
                reasons: conflicts,
              });
            allowed.push({
              serviceVersionId: svId,
              serviceVersionHash: v.service_version_hash as Hex,
              provider: v.payout_address as Address,
              evaluator: ev.address as Address,
            });
          }
          continue;
        }
        // Step 13: the tenant's allowlists apply to v1 versions too.
        const v1Blocked = v1PolicyExclusions(policy, c, "public").filter(
          (r) => r !== "TENANT_POLICY_DATA_CLASS",
        );
        if (v1Blocked.length > 0)
          throw new FedoraError(
            "FORBIDDEN",
            "the tenant policy does not allow this service version",
            {
              serviceVersionId: svId,
              reasons: v1Blocked,
            },
          );
        const e = checkEligibility(c, { now });
        if (!e.eligible) {
          throw new FedoraError("NO_ELIGIBLE_SERVICE", "a service version cannot be approved", {
            serviceVersionId: svId,
            reasons: e.eligible ? [] : e.reasons,
          });
        }
        allowed.push({
          serviceVersionId: svId,
          serviceVersionHash: c.serviceVersionHash,
          provider: c.payoutAddress,
          evaluator: config.evaluator,
        });
      }

      const configEvaluator = config.evaluator.toLowerCase();
      const reviewerSet = new Set((b.reviewers ?? []).map((r) => r.toLowerCase()));
      if (
        reviewerSet.size > 0 &&
        !allowed.some(
          (t) =>
            t.evaluator.toLowerCase() !== configEvaluator &&
            reviewerSet.has(t.evaluator.toLowerCase()),
        )
      )
        throw new FedoraError(
          "VALIDATION_FAILED",
          "none of the approved service versions offers human review",
        );

      const vault = (await chain.predictVault(owner)).toLowerCase() as Address;
      const mandateId = randomBytes32();
      const txs: TxRequest[] = [];
      if (!(await chain.vaultExists(vault))) txs.push(chain.createVaultTx());
      if (b.depositBaseUnits && BigInt(b.depositBaseUnits) > 0n) {
        const amount = BigInt(b.depositBaseUnits);
        txs.push(chain.approveTx(vault, amount), chain.depositTx(vault, amount));
      }
      txs.push(
        chain.createMandateTx(vault, mandateId, {
          agent,
          validFrom: BigInt(validFrom),
          validUntil: BigInt(b.validUntil),
          maxJobDuration: BigInt(b.maxJobDuration),
          totalCap,
          dailyCap,
          perJobCap,
        }),
      );
      for (const a of allowed) {
        txs.push(
          chain.setAllowedTx(vault, mandateId, a.serviceVersionHash, a.provider, a.evaluator),
        );
      }

      const id = newId("mdt");
      await sql.begin(async (tx) => {
        await tx`INSERT INTO mandates (id, org_id, chain_id, vault, owner_address, mandate_id, agent_address, valid_from,
                                       valid_until, max_job_duration, total_cap, daily_cap, per_job_cap, allowed, status)
                 VALUES (${id}, ${t.orgId}, ${config.chainId}, ${vault}, ${owner}, ${mandateId}, ${agent}, ${validFrom},
                         ${b.validUntil}, ${b.maxJobDuration}, ${b.totalCap}, ${b.dailyCap}, ${b.perJobCap},
                         ${tx.json(allowed as never)}, 'PREPARED')`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "mandate.prepared",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
          metadata: {
            mandateId,
            vault,
            agent,
            totalCap: b.totalCap,
            dailyCap: b.dailyCap,
            perJobCap: b.perJobCap,
          },
        });
      });
      return reply.code(201).send({
        id,
        mandateId,
        vault,
        status: "PREPARED",
        signer: owner,
        transactions: txs,
        next: `sign and send the transactions in order from ${owner}, then POST /v1/mandates/${id}/sync`,
      });
    },
  );

  app.post(
    "/mandates/:id/sync",
    {
      schema: {
        tags: ["authority"],
        summary: "Read the mandate from the vault and activate it if it matches what was prepared",
        params: idParam("mdt"),
        response: errors(401, 403, 404, 422, 503),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "mandates:write", "customer");
      const { id } = req.params as { id: string };
      const m = await load(t.orgId, id);
      const now = await chain.blockTimestamp();
      const mismatches: string[] = [];
      let onChain: { exists: boolean; active: boolean } = { exists: false, active: false };
      for (const a of m.allowed) {
        const s = await chain.mandateState({
          vault: m.vault,
          mandateId: m.mandate_id,
          serviceHash: a.serviceVersionHash,
          provider: a.provider,
          evaluator: a.evaluator,
          now,
        });
        onChain = { exists: s.exists, active: s.active };
        if (!s.exists) break;
        if (!s.tupleApproved)
          mismatches.push(`tuple for ${a.serviceVersionId} not approved on-chain`);
        const expect: [string, string, string][] = [
          ["agent", s.agent.toLowerCase(), m.agent_address],
          ["vaultOwner", s.vaultOwner.toLowerCase(), m.owner_address],
          ["validFrom", s.validFrom.toString(), m.valid_from],
          ["validUntil", s.validUntil.toString(), m.valid_until],
          ["maxJobDuration", s.maxJobDuration.toString(), m.max_job_duration],
          ["totalCap", s.totalCap.toString(), m.total_cap],
          ["dailyCap", s.dailyCap.toString(), m.daily_cap],
          ["perJobCap", s.perJobCap.toString(), m.per_job_cap],
        ];
        for (const [field, got, want] of expect) {
          if (got !== want) mismatches.push(`${field}: on-chain ${got}, prepared ${want}`);
        }
      }
      const unique = [...new Set(mismatches)];
      let status = m.status;
      if (onChain.exists && !onChain.active) status = "REVOKED";
      else if (onChain.exists && unique.length === 0) status = "ACTIVE";
      await sql.begin(async (tx) => {
        await tx`UPDATE mandates SET status = ${status}, synced_at = now(), row_version = row_version + 1
                  WHERE id = ${id} AND org_id = ${t.orgId}`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "mandate.synced",
          decision: unique.length === 0 ? "INFO" : "DENY",
          ...(unique.length > 0 ? { reason: "ON_CHAIN_MISMATCH" } : {}),
          subject: id,
          correlationId: req.id,
          metadata: { status, onChain, mismatches: unique },
        });
      });
      if (onChain.exists && unique.length > 0 && status !== "REVOKED") {
        throw new FedoraError(
          "STATE_CONFLICT",
          "on-chain mandate does not match what was prepared",
          {
            mismatches: unique,
          },
        );
      }
      return { ...mandateView({ ...m, status, synced_at: new Date() }), onChain };
    },
  );

  app.get(
    "/mandates/:id",
    {
      schema: {
        tags: ["authority"],
        summary: "Read a mandate",
        params: idParam("mdt"),
        response: errors(401, 404),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const { id } = req.params as { id: string };
      return mandateView(await load(t.orgId, id));
    },
  );

  app.post(
    "/mandates/:id/revoke",
    {
      schema: {
        tags: ["authority"],
        summary: "Prepare the owner-signed revoke transaction; sync afterwards to record it",
        params: idParam("mdt"),
        response: errors(401, 403, 404),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "mandates:write", "customer");
      const { id } = req.params as { id: string };
      const m = await load(t.orgId, id);
      await audit(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "mandate.revoke_prepared",
        decision: "INFO",
        subject: id,
        correlationId: req.id,
      });
      return {
        id,
        signer: m.owner_address,
        transactions: [chain.revokeMandateTx(m.vault, m.mandate_id)],
        next: `sign from ${m.owner_address}, then POST /v1/mandates/${id}/sync`,
      };
    },
  );
}
