import { FedoraError, newId } from "@fedora/domain";
import type { FastifyInstance } from "fastify";
import { type Address, getAddress, recoverMessageAddress } from "viem";
import type { AppContext } from "../app.ts";
import { audit } from "../audit.ts";
import { requirePrincipal, requireTenant } from "../auth.ts";
import { SLOT_HELD } from "../catalog.ts";
import type { Db } from "../db.ts";
import { decodeCursor, encodeCursor, errorsV2, idParam, paginationQuery } from "../schemas.ts";

/**
 * Leases and the external evaluator network (plan Step 15; PRD v2 §19.3, §19.4; ADR-017).
 *
 * Evaluators: an evaluator operator (organization kind "evaluator") registers a signing key with proof that
 * it controls it, the profiles it evaluates, its capacity and the organizations it declares conflicts with.
 * Only the platform activates or suspends one. Selection happens before funding (quote and mandate):
 *
 *   E-04    an evaluator that is not ACTIVE, is at capacity, lacks the profile or declares a conflict
 *           with the provider is excluded; after funding, an unavailable evaluator means expiry and refund
 *   SEC-03  a provider cannot register, activate or be its own evaluator: provider organizations hold no
 *           evaluator scope, only the platform activates, and an evaluator run by the provider's own
 *           organization or holding the provider's payout key is a conflict
 *
 * Leases: a provider offers a tenant a time-limited entitlement to a number of jobs of one service version;
 * the tenant accepts. Each job is still a fixed-price escrow job; a quote under the lease reserves one unit
 * atomically (L-01), a delivered job uses it, an expired or unfunded one releases it.
 */
export interface EvaluatorRow {
  id: string;
  org_id: string;
  address: string;
  profiles: string[];
  capacity: number;
  conflicts: string[];
  status: "PENDING" | "ACTIVE" | "SUSPENDED";
}

export const registrationMessage = (orgId: string, address: string) =>
  `fedora:evaluator-registration:${orgId}:${address.toLowerCase()}`;

/** Why this evaluator may not evaluate this provider's job under this profile (empty: eligible). */
export async function evaluatorConflicts(
  db: Db,
  ev: EvaluatorRow,
  job: { providerOrgId: string; payout: string; profileId: string },
): Promise<string[]> {
  const out: string[] = [];
  if (ev.status !== "ACTIVE") out.push("EVALUATOR_UNAVAILABLE");
  if (!ev.profiles.includes(job.profileId)) out.push("EVALUATOR_PROFILE_UNSUPPORTED");
  if (ev.org_id === job.providerOrgId) out.push("EVALUATOR_IS_PROVIDER_ORG");
  if (ev.address === job.payout.toLowerCase()) out.push("EVALUATOR_IS_PROVIDER");
  if (ev.conflicts.includes(job.providerOrgId)) out.push("EVALUATOR_DECLARED_CONFLICT");
  // A member of the provider's organization holding this key is a conflict too.
  const [member] = await db`
    SELECT 1 FROM wallet_bindings w JOIN memberships m ON m.principal_id = w.principal_id
     WHERE w.address = ${ev.address} AND w.revoked_at IS NULL AND m.org_id = ${job.providerOrgId}`;
  if (member) out.push("EVALUATOR_IN_PROVIDER_ORG");
  // The same people on both sides is a conflict even with a fresh key: any member of the evaluator's
  // organization, or whoever registered the key, belonging to the provider's (security review, Step 15).
  const [shared] = await db`
    SELECT 1 FROM memberships pm
     WHERE pm.org_id = ${job.providerOrgId}
       AND (pm.principal_id IN (SELECT em.principal_id FROM memberships em WHERE em.org_id = ${ev.org_id})
            OR pm.principal_id = (SELECT created_by FROM evaluators WHERE id = ${ev.id}))
     LIMIT 1`;
  if (shared) out.push("EVALUATOR_SHARES_PEOPLE_WITH_PROVIDER");
  const [{ n }] = (await db`SELECT count(*)::int AS n FROM quotes qt
                            WHERE lower(qt.agreement->>'evaluator') = ${ev.address}
                              AND ${db.unsafe(SLOT_HELD)}`) as unknown as [{ n: number }];
  if (n >= ev.capacity) out.push("EVALUATOR_AT_CAPACITY");
  return out;
}

export async function loadEvaluator(db: Db, id: string): Promise<EvaluatorRow | null> {
  const [e] = await db<EvaluatorRow[]>`
    SELECT id, org_id, address, profiles, capacity, conflicts, status FROM evaluators WHERE id = ${id}`;
  return e ?? null;
}

/** Settles a lease's reservations from their jobs and quotes (idempotent). */
export async function reconcileLease(db: Db, leaseId: string) {
  await db`UPDATE lease_reservations r SET status = 'USED', settled_at = now()
            FROM quotes q JOIN jobs j ON j.quote_id = q.id
           WHERE r.lease_id = ${leaseId} AND r.status = 'RESERVED' AND r.quote_id = q.id
             AND j.status IN ('COMPLETED', 'REJECTED')`;
  await db`UPDATE lease_reservations r SET status = 'RELEASED', settled_at = now()
            FROM quotes q
           WHERE r.lease_id = ${leaseId} AND r.status = 'RESERVED' AND r.quote_id = q.id
             AND (EXISTS (SELECT 1 FROM jobs j WHERE j.quote_id = q.id AND j.status = 'EXPIRED')
                  OR (NOT EXISTS (SELECT 1 FROM jobs j WHERE j.quote_id = q.id)
                      AND (q.status = 'DECLINED' OR q.quote_expiry <= now())))`;
}

/**
 * L-01: reserves one unit of an active lease for a quote, atomically (the lease row is locked for the
 * transaction). Throws when the lease does not cover this buyer, version or time, or has no unit or
 * concurrency left.
 */
export async function reserveLeaseUnit(
  tx: Db,
  o: {
    leaseId: string;
    buyerOrgId: string;
    serviceVersionId: string;
    quoteId: string;
    now: number;
  },
) {
  const [l] = await tx<
    {
      status: string;
      buyer_org_id: string;
      service_version_id: string;
      start_at: string;
      end_at: string;
      total_units: number;
      max_concurrent: number;
    }[]
  >`SELECT status, buyer_org_id, service_version_id, start_at::text, end_at::text, total_units, max_concurrent
      FROM leases WHERE id = ${o.leaseId} FOR UPDATE`;
  if (!l || l.buyer_org_id !== o.buyerOrgId) throw new FedoraError("NOT_FOUND", "lease not found");
  const reasons: string[] = [];
  if (l.status !== "ACTIVE") reasons.push(`LEASE_${l.status}`);
  if (l.service_version_id !== o.serviceVersionId) reasons.push("LEASE_OTHER_SERVICE_VERSION");
  if (o.now < Number(l.start_at) || o.now >= Number(l.end_at)) reasons.push("LEASE_OUTSIDE_WINDOW");
  if (reasons.length > 0)
    throw new FedoraError("FORBIDDEN", "the lease does not cover this job", { reasons });
  await reconcileLease(tx, o.leaseId);
  const [c] = await tx<{ reserved: number; used: number }[]>`
    SELECT count(*) FILTER (WHERE status = 'RESERVED')::int AS reserved,
           count(*) FILTER (WHERE status = 'USED')::int AS used
      FROM lease_reservations WHERE lease_id = ${o.leaseId}`;
  const reserved = c?.reserved ?? 0;
  const used = c?.used ?? 0;
  if (reserved + used >= l.total_units)
    throw new FedoraError("FORBIDDEN", "the lease has no unit left", {
      reasons: ["LEASE_EXHAUSTED"],
    });
  if (reserved >= l.max_concurrent)
    throw new FedoraError("FORBIDDEN", "the lease's concurrent jobs are all in use", {
      reasons: ["LEASE_CONCURRENCY_LIMIT"],
    });
  await tx`INSERT INTO lease_reservations (quote_id, lease_id) VALUES (${o.quoteId}, ${o.leaseId})`;
}

export async function networkRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql } = ctx;

  // ------------------------------------------------------------------ evaluators

  const evaluatorView = (e: EvaluatorRow) => ({
    evaluatorId: e.id,
    operatorOrgId: e.org_id,
    address: e.address,
    profiles: e.profiles,
    capacity: e.capacity,
    declaredConflicts: e.conflicts,
    status: e.status,
  });

  app.post(
    "/evaluators",
    {
      schema: {
        tags: ["network-v2"],
        summary:
          "Register an evaluator key (evaluator organizations only); the platform activates it",
        description:
          "The signature proves control of the key: EIP-191 over 'fedora:evaluator-registration:<orgId>:<address>'.",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["address", "signature", "profiles", "capacity"],
          properties: {
            address: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
            signature: { type: "string", pattern: "^0x[0-9a-fA-F]{130}$" },
            profiles: {
              type: "array",
              minItems: 1,
              maxItems: 50,
              uniqueItems: true,
              items: { type: "string", pattern: "^[a-z][a-z0-9-]{0,63}$" },
            },
            capacity: { type: "integer", minimum: 1, maximum: 10000 },
            conflicts: {
              type: "array",
              maxItems: 100,
              uniqueItems: true,
              items: { type: "string", pattern: "^org_[A-Za-z0-9_]{1,64}$" },
            },
          },
        },
        response: errorsV2(400, 401, 403, 409),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "evaluators:write", "evaluator");
      const b = req.body as {
        address: Address;
        signature: `0x${string}`;
        profiles: string[];
        capacity: number;
        conflicts?: string[];
      };
      const address = b.address.toLowerCase();
      const signer = await recoverMessageAddress({
        message: registrationMessage(t.orgId, address),
        signature: b.signature,
      }).catch(() => null);
      if (!signer || signer.toLowerCase() !== address)
        throw new FedoraError("FORBIDDEN", "the signature does not prove control of this key");
      const [platformKey] =
        await sql`SELECT 1 WHERE ${address} IN (${ctx.config.evaluator.toLowerCase()}, ${ctx.config.platform.toLowerCase()})`;
      if (platformKey)
        throw new FedoraError("FORBIDDEN", "a platform key cannot be an external evaluator");
      const id = newId("evr");
      const rows =
        await sql`INSERT INTO evaluators (id, org_id, address, profiles, capacity, conflicts, created_by)
                             VALUES (${id}, ${t.orgId}, ${address}, ${b.profiles}, ${b.capacity}, ${b.conflicts ?? []},
                                     ${t.principalId})
                             ON CONFLICT (address) DO NOTHING RETURNING id`;
      if (rows.length === 0)
        throw new FedoraError("STATE_CONFLICT", "this key is already registered");
      await audit(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "evaluator.registered",
        decision: "ALLOW",
        subject: id,
        correlationId: req.id,
        metadata: { address: getAddress(address), profiles: b.profiles, capacity: b.capacity },
      });
      return reply.code(201).send(evaluatorView((await loadEvaluator(sql, id)) as EvaluatorRow));
    },
  );

  for (const [action, to] of [
    ["activate", "ACTIVE"],
    ["suspend", "SUSPENDED"],
  ] as const) {
    app.post(
      `/evaluators/:id/${action}`,
      {
        schema: {
          tags: ["network-v2"],
          summary: `${action === "activate" ? "Activate" : "Suspend"} an evaluator (platform only)`,
          params: idParam("evr"),
          body: {
            type: "object",
            additionalProperties: false,
            properties: { reason: { type: "string", maxLength: 200 } },
          },
          response: errorsV2(401, 403, 404),
        },
      },
      async (req) => {
        const t = await requireTenant(sql, req, "catalog:write", "platform");
        const { id } = req.params as { id: string };
        const { reason } = (req.body ?? {}) as { reason?: string };
        const r =
          await sql`UPDATE evaluators SET status = ${to}, status_reason = ${reason ?? null}, updated_at = now()
                             WHERE id = ${id} RETURNING id`;
        if (r.length === 0) throw new FedoraError("NOT_FOUND", "evaluator not found");
        await audit(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: `evaluator.${action}d`,
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
          ...(reason ? { reason } : {}),
        });
        return evaluatorView((await loadEvaluator(sql, id)) as EvaluatorRow);
      },
    );
  }

  app.get(
    "/evaluators",
    {
      schema: {
        tags: ["network-v2"],
        summary: "Active evaluators, optionally for one profile",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { profileId: { type: "string", pattern: "^[a-z][a-z0-9-]{0,63}$" } },
        },
        response: errorsV2(401),
      },
    },
    async (req) => {
      requirePrincipal(req);
      const { profileId } = req.query as { profileId?: string };
      const rows = await sql<EvaluatorRow[]>`
        SELECT id, org_id, address, profiles, capacity, conflicts, status FROM evaluators
         WHERE status = 'ACTIVE' ${profileId ? sql`AND ${profileId} = ANY(profiles)` : sql``}
         ORDER BY created_at`;
      return { data: rows.map(evaluatorView) };
    },
  );

  // ------------------------------------------------------------------ leases

  interface LeaseRow {
    id: string;
    provider_org_id: string;
    buyer_org_id: string;
    service_version_id: string;
    start_at: string;
    end_at: string;
    total_units: number;
    max_concurrent: number;
    status: string;
  }
  async function leaseView(id: string, orgId: string) {
    const [l] = await sql<LeaseRow[]>`
      SELECT id, provider_org_id, buyer_org_id, service_version_id, start_at::text, end_at::text, total_units,
             max_concurrent, status FROM leases
       WHERE id = ${id} AND (provider_org_id = ${orgId} OR buyer_org_id = ${orgId})`;
    if (!l) throw new FedoraError("NOT_FOUND", "lease not found");
    await reconcileLease(sql, id);
    const [c] = await sql<{ reserved: number; used: number; released: number }[]>`
      SELECT count(*) FILTER (WHERE status = 'RESERVED')::int AS reserved,
             count(*) FILTER (WHERE status = 'USED')::int AS used,
             count(*) FILTER (WHERE status = 'RELEASED')::int AS released
        FROM lease_reservations WHERE lease_id = ${id}`;
    const reserved = c?.reserved ?? 0;
    const used = c?.used ?? 0;
    return {
      leaseId: l.id,
      status: l.status,
      providerOrgId: l.provider_org_id,
      buyerOrgId: l.buyer_org_id,
      serviceVersionId: l.service_version_id,
      startAt: Number(l.start_at),
      endAt: Number(l.end_at),
      units: {
        total: l.total_units,
        used,
        reserved,
        released: c?.released ?? 0,
        remaining: l.total_units - used - reserved,
      },
      maxConcurrent: l.max_concurrent,
      note: "A lease limits and meters access; every job is still paid as a fixed-price escrow job.",
    };
  }

  app.post(
    "/leases",
    {
      schema: {
        tags: ["network-v2"],
        summary:
          "Offer a tenant a lease on one of your service versions (the tenant must accept it)",
        body: {
          type: "object",
          additionalProperties: false,
          required: [
            "serviceVersionId",
            "buyerOrgId",
            "startAt",
            "endAt",
            "totalUnits",
            "maxConcurrent",
          ],
          properties: {
            serviceVersionId: { type: "string", pattern: "^sv_[A-Za-z0-9_]{1,64}$" },
            buyerOrgId: { type: "string", pattern: "^org_[A-Za-z0-9_]{1,64}$" },
            startAt: { type: "integer", minimum: 0 },
            endAt: { type: "integer", minimum: 1 },
            totalUnits: { type: "integer", minimum: 1, maximum: 1000000 },
            maxConcurrent: { type: "integer", minimum: 1, maximum: 1000 },
          },
        },
        response: errorsV2(400, 401, 403, 404),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const b = req.body as {
        serviceVersionId: string;
        buyerOrgId: string;
        startAt: number;
        endAt: number;
        totalUnits: number;
        maxConcurrent: number;
      };
      if (b.endAt <= b.startAt)
        throw new FedoraError("VALIDATION_FAILED", "endAt must be after startAt");
      const [v] =
        await sql`SELECT 1 FROM service_versions WHERE id = ${b.serviceVersionId} AND org_id = ${t.orgId}`;
      if (!v) throw new FedoraError("NOT_FOUND", "service version not found");
      const [buyer] =
        await sql`SELECT 1 FROM organizations WHERE id = ${b.buyerOrgId} AND kind = 'customer'`;
      if (!buyer) throw new FedoraError("NOT_FOUND", "customer organization not found");
      const id = newId("lse");
      await sql`INSERT INTO leases (id, provider_org_id, buyer_org_id, service_version_id, start_at, end_at,
                                    total_units, max_concurrent, created_by)
                VALUES (${id}, ${t.orgId}, ${b.buyerOrgId}, ${b.serviceVersionId}, ${b.startAt}, ${b.endAt},
                        ${b.totalUnits}, ${b.maxConcurrent}, ${t.principalId})`;
      await audit(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "lease.offered",
        decision: "ALLOW",
        subject: id,
        correlationId: req.id,
        metadata: { buyer: b.buyerOrgId, totalUnits: b.totalUnits },
      });
      return reply.code(201).send(await leaseView(id, t.orgId));
    },
  );

  app.get(
    "/leases",
    {
      schema: {
        tags: ["network-v2"],
        summary:
          "Leases where the caller's organization is the provider or the buyer, newest first",
        description: "Unit counts are on GET /leases/{id}, which reconciles them first.",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            ...paginationQuery,
            status: { enum: ["OFFERED", "ACTIVE", "DECLINED", "REVOKED"] },
            side: { enum: ["provider", "buyer"] },
          },
        },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "jobs:read");
      const q = req.query as {
        cursor?: string;
        limit: number;
        status?: string;
        side?: "provider" | "buyer";
      };
      const before = decodeCursor(q.cursor);
      const side =
        q.side === "provider"
          ? sql`provider_org_id = ${t.orgId}`
          : q.side === "buyer"
            ? sql`buyer_org_id = ${t.orgId}`
            : sql`(provider_org_id = ${t.orgId} OR buyer_org_id = ${t.orgId})`;
      const rows = await sql<(LeaseRow & { created_at: Date })[]>`
        SELECT id, provider_org_id, buyer_org_id, service_version_id, start_at::text, end_at::text, total_units,
               max_concurrent, status, created_at
          FROM leases
         WHERE ${side} ${q.status ? sql`AND status = ${q.status}` : sql``}
               ${before ? sql`AND id < ${before}` : sql``}
         ORDER BY id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map((l) => ({
          leaseId: l.id,
          status: l.status,
          side: l.provider_org_id === t.orgId ? "provider" : "buyer",
          providerOrgId: l.provider_org_id,
          buyerOrgId: l.buyer_org_id,
          serviceVersionId: l.service_version_id,
          startAt: Number(l.start_at),
          endAt: Number(l.end_at),
          totalUnits: l.total_units,
          maxConcurrent: l.max_concurrent,
          createdAt: l.created_at.toISOString(),
        })),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.get(
    "/leases/:id",
    {
      schema: {
        tags: ["network-v2"],
        summary: "A lease and its units (provider or buyer)",
        params: idParam("lse"),
        response: errorsV2(401, 403, 404),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const orgs = await sql<{ org_id: string }[]>`
        SELECT org_id FROM memberships WHERE principal_id = ${p.id}
        UNION SELECT ${p.orgId ?? ""}::text`;
      const { id } = req.params as { id: string };
      for (const o of orgs) {
        try {
          return await leaseView(id, o.org_id);
        } catch (e) {
          if (!(e instanceof FedoraError && e.code === "NOT_FOUND")) throw e;
        }
      }
      throw new FedoraError("NOT_FOUND", "lease not found");
    },
  );

  for (const [action, to, side] of [
    ["accept", "ACTIVE", "buyer"],
    ["decline", "DECLINED", "buyer"],
    ["revoke", "REVOKED", "either"],
  ] as const) {
    app.post(
      `/leases/:id/${action}`,
      {
        schema: {
          tags: ["network-v2"],
          summary: `${action[0]?.toUpperCase()}${action.slice(1)} a lease`,
          params: idParam("lse"),
          response: errorsV2(401, 403, 404, 409),
        },
      },
      async (req) => {
        const t =
          side === "buyer"
            ? await requireTenant(sql, req, "mandates:write", "customer")
            : await requireTenant(sql, req, "audit:read");
        const { id } = req.params as { id: string };
        const from = action === "revoke" ? ["OFFERED", "ACTIVE"] : ["OFFERED"];
        const who =
          side === "buyer"
            ? sql`buyer_org_id = ${t.orgId}`
            : sql`(buyer_org_id = ${t.orgId} OR provider_org_id = ${t.orgId})`;
        if (action === "revoke" && t.orgKind === "customer" && !t.scopes.has("mandates:write"))
          throw new FedoraError("FORBIDDEN", "missing scope mandates:write");
        if (action === "revoke" && t.orgKind === "provider" && !t.scopes.has("registry:write"))
          throw new FedoraError("FORBIDDEN", "missing scope registry:write");
        const r =
          await sql`UPDATE leases SET status = ${to}, decided_by = ${t.principalId}, updated_at = now()
                             WHERE id = ${id} AND ${who} AND status = ANY(${from}) RETURNING id`;
        if (r.length === 0) {
          await leaseView(id, t.orgId); // NOT_FOUND for anyone else
          throw new FedoraError(
            "STATE_CONFLICT",
            `the lease cannot ${action} from its current status`,
          );
        }
        await audit(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: `lease.${action}`,
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
        });
        return leaseView(id, t.orgId);
      },
    );
  }
}
