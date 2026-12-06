import { canonicalize, FedoraError, newId, sha256Label } from "@fedora/domain";
import { guardedPost } from "@fedora/netguard";
import type { AnyAgreement } from "@fedora/schemas";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app.ts";
import { audit } from "../audit.ts";
import { ROLES, type Role, requireHuman, requireTenant, type Tenant } from "../auth.ts";
import { errorsV2, idParam } from "../schemas.ts";
import {
  assertPolicy,
  type DataClass,
  exportRefusal,
  loadPolicy,
  type TenantPolicy,
} from "../tenant-policy.ts";

/**
 * Enterprise governance (plan Step 13; PRD v2 §19.1; ADR-015):
 *
 *   members    tenant roles with separation of duties; only an owner grants owner, admin or
 *              finance_approver; nobody changes their own role; the last owner stays
 *   policy     the tenant's allowlists and export destinations, versioned (history is append-only)
 *   access     a provider grants named tenants access to a private service (private catalog)
 *   exports    evidence leaves the platform only to a destination the tenant's policy lists, and
 *              non-public evidence only to a tenant-private one (E-03); every attempt is recorded
 */
const MONEY_OR_ADMIN: readonly Role[] = ["owner", "admin", "finance_approver"];

async function roleOf(ctx: AppContext, t: Tenant): Promise<Role | null> {
  const [m] = await ctx.sql<{ role: Role }[]>`
    SELECT role FROM memberships WHERE org_id = ${t.orgId} AND principal_id = ${t.principalId}`;
  return m?.role ?? null;
}

export async function enterpriseRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql, config } = ctx;

  // ------------------------------------------------------------------ members

  app.get(
    "/members",
    {
      schema: {
        tags: ["enterprise-v2"],
        summary: "Members of the caller's organization and their roles",
        response: errorsV2(401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "audit:read");
      const rows = await sql<
        { principal_id: string; role: Role; created_at: Date; wallets: string[] }[]
      >`
        SELECT m.principal_id, m.role, m.created_at,
               COALESCE((SELECT array_agg(address) FROM wallet_bindings w
                          WHERE w.principal_id = m.principal_id AND w.revoked_at IS NULL), '{}') AS wallets
          FROM memberships m WHERE m.org_id = ${t.orgId} ORDER BY m.created_at`;
      return {
        data: rows.map((r) => ({
          principalId: r.principal_id,
          role: r.role,
          wallets: r.wallets,
          since: r.created_at.toISOString(),
        })),
      };
    },
  );

  /** Separation of duties for every membership change; throws on a refusal. */
  async function assertMayAssign(
    t: Tenant,
    target: string,
    role: Role | null,
    current: Role | null,
  ) {
    if (target === t.principalId)
      throw new FedoraError("FORBIDDEN", "nobody changes their own membership", {
        reasons: ["SELF_ASSIGNMENT"],
      });
    const mine = await roleOf(ctx, t);
    const touchesPower =
      (role !== null && MONEY_OR_ADMIN.includes(role)) ||
      (current !== null && MONEY_OR_ADMIN.includes(current));
    if (touchesPower && mine !== "owner")
      throw new FedoraError(
        "FORBIDDEN",
        "only an owner grants or removes owner, admin or finance_approver",
        {
          reasons: ["SEPARATION_OF_DUTIES"],
        },
      );
    if (current === "owner" && role !== "owner") {
      const [{ n }] = (await sql`SELECT count(*)::int AS n FROM memberships
                                  WHERE org_id = ${t.orgId} AND role = 'owner'`) as unknown as [
        { n: number },
      ];
      if (n <= 1)
        throw new FedoraError("STATE_CONFLICT", "an organization keeps at least one owner");
    }
  }

  app.put(
    "/members",
    {
      schema: {
        tags: ["enterprise-v2"],
        summary:
          "Invite a verified wallet's principal to the organization, or change a member's role",
        description:
          "A non-member is invited: the membership exists only once they accept (POST /v2/invitations/{id}/accept). " +
          "Separation of duties: only an owner grants or removes owner, admin or finance_approver, nobody " +
          "changes their own role, and the last owner cannot be removed. The wallet must have signed in.",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["address", "role"],
          properties: {
            address: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
            role: { enum: [...ROLES] },
          },
        },
        response: errorsV2(400, 401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "members:write");
      const b = req.body as { address: string; role: Role };
      const [w] = await sql<{ principal_id: string; kind: string }[]>`
        SELECT w.principal_id, p.kind FROM wallet_bindings w JOIN principals p ON p.id = w.principal_id
         WHERE w.address = ${b.address.toLowerCase()} AND w.revoked_at IS NULL`;
      if (!w || w.kind !== "human")
        throw new FedoraError("NOT_FOUND", "no signed-in human with that wallet");
      if (b.role === "provider_manager" && t.orgKind !== "provider")
        throw new FedoraError(
          "VALIDATION_FAILED",
          "provider_manager is a provider organization role",
        );
      const [cur] = await sql<{ role: Role }[]>`
        SELECT role FROM memberships WHERE org_id = ${t.orgId} AND principal_id = ${w.principal_id}`;
      await assertMayAssign(t, w.principal_id, b.role, cur?.role ?? null);
      if (!cur) {
        // Not a member yet: invite. The membership exists only if the invited principal accepts.
        const id = newId("inv");
        await sql.begin(async (tx) => {
          await tx`UPDATE member_invitations SET status = 'EXPIRED', decided_at = now()
                    WHERE org_id = ${t.orgId} AND principal_id = ${w.principal_id} AND status = 'PENDING'`;
          await tx`INSERT INTO member_invitations (id, org_id, principal_id, role, invited_by, expires_at)
                   VALUES (${id}, ${t.orgId}, ${w.principal_id}, ${b.role}, ${t.principalId},
                           now() + interval '7 days')`;
          await audit(tx, {
            orgId: t.orgId,
            actorId: t.principalId,
            action: "member.invited",
            decision: "ALLOW",
            subject: w.principal_id,
            correlationId: req.id,
            metadata: { role: b.role, invitationId: id },
          });
        });
        return { principalId: w.principal_id, role: b.role, status: "INVITED", invitationId: id };
      }
      await sql.begin(async (tx) => {
        await tx`INSERT INTO memberships (org_id, principal_id, role) VALUES (${t.orgId}, ${w.principal_id}, ${b.role})
                 ON CONFLICT (org_id, principal_id) DO UPDATE SET role = EXCLUDED.role`;
        // Invitations this member sent may now exceed what they can grant: they lapse with the change.
        await tx`UPDATE member_invitations SET status = 'EXPIRED', decided_at = now()
                  WHERE org_id = ${t.orgId} AND invited_by = ${w.principal_id} AND status = 'PENDING'`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "member.role_set",
          decision: "ALLOW",
          subject: w.principal_id,
          correlationId: req.id,
          metadata: { from: cur?.role ?? null, to: b.role },
        });
      });
      return {
        principalId: w.principal_id,
        role: b.role,
        status: "ROLE_CHANGED",
        previousRole: cur.role,
      };
    },
  );

  app.get(
    "/invitations",
    {
      schema: {
        tags: ["enterprise-v2"],
        summary: "Pending invitations for the signed-in human",
        response: errorsV2(401, 403),
      },
    },
    async (req) => {
      const p = requireHuman(req);
      const rows = await sql<
        { id: string; org_id: string; name: string; role: string; expires_at: Date }[]
      >`
        SELECT i.id, i.org_id, o.name, i.role, i.expires_at FROM member_invitations i
          JOIN organizations o ON o.id = i.org_id
         WHERE i.principal_id = ${p.id} AND i.status = 'PENDING' AND i.expires_at > now()
         ORDER BY i.created_at`;
      return {
        data: rows.map((r) => ({
          invitationId: r.id,
          orgId: r.org_id,
          organization: r.name,
          role: r.role,
          expiresAt: r.expires_at.toISOString(),
        })),
      };
    },
  );

  for (const action of ["accept", "decline"] as const) {
    app.post(
      `/invitations/:id/${action}`,
      {
        schema: {
          tags: ["enterprise-v2"],
          summary: `${action === "accept" ? "Accept" : "Decline"} an invitation (the invited human only)`,
          params: idParam("inv"),
          response: errorsV2(401, 403, 404, 409),
        },
      },
      async (req) => {
        const p = requireHuman(req);
        const { id } = req.params as { id: string };
        return sql.begin(async (tx) => {
          const [inv] = await tx<
            { org_id: string; role: Role; status: string; expired: boolean }[]
          >`
            SELECT org_id, role, status, (expires_at <= now()) AS expired FROM member_invitations
             WHERE id = ${id} AND principal_id = ${p.id} FOR UPDATE`;
          // Someone else's invitation is NOT_FOUND, like one that does not exist.
          if (!inv) throw new FedoraError("NOT_FOUND", "invitation not found");
          if (inv.status !== "PENDING" || inv.expired)
            throw new FedoraError("STATE_CONFLICT", "the invitation is no longer open");
          if (action === "accept") {
            // The sender must still be allowed to grant this role now, not only when they sent it.
            const [sender] = await tx<{ role: Role }[]>`
              SELECT m.role FROM member_invitations i JOIN memberships m
                ON m.org_id = i.org_id AND m.principal_id = i.invited_by WHERE i.id = ${id}`;
            const senderMay =
              sender !== undefined &&
              (MONEY_OR_ADMIN.includes(inv.role)
                ? sender.role === "owner"
                : ["owner", "admin", "security_admin"].includes(sender.role));
            if (!senderMay)
              throw new FedoraError(
                "STATE_CONFLICT",
                "the invitation's sender can no longer grant this role",
              );
          }
          await tx`UPDATE member_invitations SET status = ${action === "accept" ? "ACCEPTED" : "DECLINED"},
                                                 decided_at = now() WHERE id = ${id}`;
          if (action === "accept")
            await tx`INSERT INTO memberships (org_id, principal_id, role) VALUES (${inv.org_id}, ${p.id}, ${inv.role})
                     ON CONFLICT (org_id, principal_id) DO NOTHING`;
          await audit(tx, {
            orgId: inv.org_id,
            actorId: p.id,
            action: `member.invitation_${action}ed`,
            decision: "ALLOW",
            subject: p.id,
            correlationId: req.id,
            metadata: { invitationId: id, role: inv.role },
          });
          return {
            invitationId: id,
            orgId: inv.org_id,
            role: inv.role,
            status: action === "accept" ? "ACCEPTED" : "DECLINED",
          };
        });
      },
    );
  }

  app.delete(
    "/members/:principalId",
    {
      schema: {
        tags: ["enterprise-v2"],
        summary: "Remove a member (same separation-of-duties rules)",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["principalId"],
          properties: { principalId: { type: "string", pattern: "^prn_[0-9A-HJKMNP-TV-Z]{26}$" } },
        },
        response: errorsV2(401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "members:write");
      const { principalId } = req.params as { principalId: string };
      const [cur] = await sql<{ role: Role }[]>`
        SELECT role FROM memberships WHERE org_id = ${t.orgId} AND principal_id = ${principalId}`;
      if (!cur) throw new FedoraError("NOT_FOUND", "member not found");
      await assertMayAssign(t, principalId, null, cur.role);
      await sql.begin(async (tx) => {
        await tx`DELETE FROM memberships WHERE org_id = ${t.orgId} AND principal_id = ${principalId}`;
        await tx`UPDATE member_invitations SET status = 'EXPIRED', decided_at = now()
                  WHERE org_id = ${t.orgId} AND invited_by = ${principalId} AND status = 'PENDING'`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "member.removed",
          decision: "ALLOW",
          subject: principalId,
          correlationId: req.id,
          metadata: { role: cur.role },
        });
      });
      return { principalId, removed: true };
    },
  );

  // ------------------------------------------------------------------ tenant policy

  app.get(
    "/policy",
    {
      schema: {
        tags: ["enterprise-v2"],
        summary:
          "The tenant policy in force (version 0 is the default: no allowlist, no export destination)",
        response: errorsV2(401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "audit:read", "customer");
      return loadPolicy(sql, t.orgId);
    },
  );

  app.put(
    "/policy",
    {
      schema: {
        tags: ["enterprise-v2"],
        summary: "Replace the tenant policy (a new version; history is kept)",
        description:
          "Allowlists for categories, provider organizations, profiles, service versions, runtime tiers and the " +
          "maximum data class, enforced on every quote and mandate; and the destinations evidence may be " +
          "exported to. A public destination may receive public evidence only.",
        body: { type: "object" },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "policies:write", "customer");
      const policy = assertPolicy(req.body, config.exportAllowLocalHttp);
      const version = await sql.begin(async (tx) => {
        const [cur] = await tx<{ version: number }[]>`
          SELECT version FROM tenant_policies WHERE org_id = ${t.orgId} FOR UPDATE`;
        const v = (cur?.version ?? 0) + 1;
        await tx`INSERT INTO tenant_policies (org_id, policy, version, updated_by)
                 VALUES (${t.orgId}, ${tx.json(policy as never)}, ${v}, ${t.principalId})
                 ON CONFLICT (org_id) DO UPDATE SET policy = EXCLUDED.policy, version = EXCLUDED.version,
                                                    updated_by = EXCLUDED.updated_by, updated_at = now()`;
        await tx`INSERT INTO tenant_policy_versions (org_id, version, policy, created_by)
                 VALUES (${t.orgId}, ${v}, ${tx.json(policy as never)}, ${t.principalId})`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "policy.updated",
          decision: "ALLOW",
          subject: t.orgId,
          correlationId: req.id,
          metadata: { version: v, policySha256: sha256Label(canonicalize(policy as never)) },
        });
        return v;
      });
      return { policy, version };
    },
  );

  // ------------------------------------------------------------------ private catalog access

  for (const action of ["grant", "revoke"] as const) {
    app.post(
      `/services/:id/access/${action}`,
      {
        schema: {
          tags: ["enterprise-v2"],
          summary: `${action === "grant" ? "Grant" : "Revoke"} a tenant's access to one of your private services`,
          params: idParam("svc"),
          body: {
            type: "object",
            additionalProperties: false,
            required: ["orgId"],
            properties: { orgId: { type: "string", pattern: "^org_[A-Za-z0-9_]{1,64}$" } },
          },
          response: errorsV2(400, 401, 403, 404),
        },
      },
      async (req) => {
        const t = await requireTenant(sql, req, "registry:write", "provider");
        const { id } = req.params as { id: string };
        const { orgId } = req.body as { orgId: string };
        const [svc] = await sql<{ visibility: string }[]>`
          SELECT visibility FROM services WHERE id = ${id} AND org_id = ${t.orgId}`;
        if (!svc) throw new FedoraError("NOT_FOUND", "service not found");
        if (svc.visibility !== "private")
          throw new FedoraError(
            "VALIDATION_FAILED",
            "access grants apply to private services only",
          );
        const [org] =
          await sql`SELECT 1 FROM organizations WHERE id = ${orgId} AND kind = 'customer'`;
        if (!org) throw new FedoraError("NOT_FOUND", "customer organization not found");
        if (action === "grant")
          await sql`INSERT INTO service_access (service_id, org_id, granted_by) VALUES (${id}, ${orgId}, ${t.principalId})
                    ON CONFLICT (service_id, org_id) DO UPDATE SET revoked_at = NULL, granted_at = now(),
                                                                  granted_by = EXCLUDED.granted_by`;
        else
          await sql`UPDATE service_access SET revoked_at = now()
                     WHERE service_id = ${id} AND org_id = ${orgId} AND revoked_at IS NULL`;
        await audit(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: `service_access.${action}`,
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
          metadata: { tenant: orgId },
        });
        return { serviceId: id, orgId, access: action === "grant" ? "GRANTED" : "REVOKED" };
      },
    );
  }

  // ------------------------------------------------------------------ evidence exports (E-03)

  app.post(
    "/jobs/:jobId/evidence/exports",
    {
      schema: {
        tags: ["enterprise-v2"],
        summary: "Export a job's evidence bundle to a destination the tenant's policy approves",
        description:
          "Refused (and recorded) unless the destination's origin is in the tenant policy and covers the job's " +
          "data class; non-public evidence goes only to a tenant-private destination. The bundle is the " +
          "evidence manifest, the verified files and their hashes; it is pushed once over a guarded " +
          "connection (no redirects, public addresses, capped time).",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["jobId"],
          properties: { jobId: { type: "string", pattern: "^0x[0-9a-fA-F]{64}$" } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["destination"],
          properties: { destination: { type: "string", minLength: 8, maxLength: 500 } },
        },
        response: errorsV2(400, 401, 403, 404, 409, 502),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "exports:create", "customer");
      const { jobId } = req.params as { jobId: string };
      const { destination } = req.body as { destination: string };
      // Only the buyer's own jobs; anyone else gets the same NOT_FOUND as for a job that does not exist.
      const [job] = await sql<
        {
          id: string;
          job_id: string;
          evidence_hash: string | null;
          agreement: AnyAgreement;
          visibility: string | null;
        }[]
      >`
        SELECT j.id, j.job_id, j.evidence_hash, q.agreement, s.visibility
          FROM jobs j JOIN quotes q ON q.id = j.quote_id
          LEFT JOIN service_versions sv ON sv.id = q.service_version_id
          LEFT JOIN services s ON s.id = sv.service_id
         WHERE j.job_id = ${jobId.toLowerCase()} AND j.org_id = ${t.orgId}`;
      if (!job) throw new FedoraError("NOT_FOUND", "job not found");
      // The evidence's class: the agreement's data class, and at least "internal" for a private-catalog
      // service (a tenant's private work stays tenant-private whatever its data class).
      const agreed = (job.agreement.dataPolicy?.class ?? "confidential") as DataClass;
      const dataClass: DataClass =
        job.visibility === "private" && agreed === "public" ? "internal" : agreed;
      const { policy } = await loadPolicy(sql, t.orgId);
      const record = (
        decision: "DELIVERED" | "BLOCKED" | "FAILED",
        reason: string | null,
        bundle: string | null,
      ) =>
        sql`INSERT INTO evidence_exports (id, org_id, job_row_id, destination, data_class, decision, reason,
                                          bundle_sha256, created_by)
            VALUES (${newId("exp")}, ${t.orgId}, ${job.id}, ${destination.slice(0, 500)}, ${dataClass}, ${decision},
                    ${reason}, ${bundle}, ${t.principalId}) RETURNING id`;
      const refusal = exportRefusal(
        policy as TenantPolicy,
        destination,
        dataClass,
        config.exportAllowLocalHttp,
      );
      if (refusal) {
        await record("BLOCKED", refusal, null);
        await audit(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "evidence.export",
          decision: "DENY",
          reason: refusal,
          subject: job.job_id,
          correlationId: req.id,
          metadata: { dataClass },
        });
        throw new FedoraError("FORBIDDEN", "the tenant policy does not allow this export", {
          reasons: [refusal],
          dataClass,
        });
      }
      if (!job.evidence_hash)
        throw new FedoraError("STATE_CONFLICT", "the job has no committed evidence");
      const [delivery] = await sql<{ id: string; manifest_jcs: string }[]>`
        SELECT id, manifest_jcs FROM executions
         WHERE job_row_id = ${job.id} AND status = 'DELIVERED' AND evidence_hash = ${job.evidence_hash}`;
      if (!delivery) throw new FedoraError("STATE_CONFLICT", "the evidence is not available");
      const files = await sql<
        { name: string; sha256: string; storage_key: string; media_type: string }[]
      >`
        SELECT name, sha256, storage_key, media_type FROM artifacts
         WHERE execution_id = ${delivery.id} AND status = 'VERIFIED' AND deleted_at IS NULL ORDER BY name`;
      const bundle = {
        type: "fedora.evidence-export",
        schemaVersion: "1.0",
        jobId: job.job_id,
        evidenceHash: job.evidence_hash,
        dataClass,
        manifest: JSON.parse(delivery.manifest_jcs),
        files: [] as { name: string; sha256: string; mediaType: string; base64: string }[],
      };
      for (const f of files) {
        const bytes = await ctx.artifacts.get(job.job_id, f.storage_key);
        if (!bytes || sha256Label(bytes) !== f.sha256)
          throw new FedoraError(
            "STATE_CONFLICT",
            `${f.name} is unavailable or does not match its hash`,
          );
        bundle.files.push({
          name: f.name,
          sha256: f.sha256,
          mediaType: f.media_type,
          base64: Buffer.from(bytes).toString("base64"),
        });
      }
      const body = new TextEncoder().encode(canonicalize(bundle as never));
      const digest = sha256Label(body);
      const sent = await guardedPost(destination, body, {
        contentType: "application/json",
        timeoutMs: 10_000,
        maxBytes: 65_536,
        headers: { "x-fedora-bundle-sha256": digest },
        ...(config.exportAllowLocalHttp ? { allowPrivate: true } : {}),
      });
      const ok = sent.ok && sent.status >= 200 && sent.status < 300;
      const [row] = await record(
        ok ? "DELIVERED" : "FAILED",
        ok ? null : sent.ok ? `HTTP_${sent.status}` : sent.error,
        digest,
      );
      await audit(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "evidence.export",
        decision: ok ? "ALLOW" : "INFO",
        ...(ok ? {} : { reason: "DELIVERY_FAILED" }),
        subject: job.job_id,
        correlationId: req.id,
        metadata: {
          destinationOrigin: new URL(destination).origin,
          bundleSha256: digest,
          dataClass,
        },
      });
      if (!ok)
        throw new FedoraError("PROVIDER_TIMEOUT", "the destination did not accept the export", {
          exportId: row?.id,
        });
      return reply.code(201).send({
        exportId: row?.id,
        decision: "DELIVERED",
        bundleSha256: digest,
        files: bundle.files.map((f) => ({ name: f.name, sha256: f.sha256 })),
        dataClass,
      });
    },
  );
}
