import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { FedoraError } from "@fedora/domain";
import type { FastifyRequest } from "fastify";
import type { Db } from "./db.ts";

/**
 * Identity model (ADR-002, PRD §21):
 *   - humans sign in with a wallet (SIWE) and get a session token; their scopes come from their role in
 *     the organization they act for
 *   - service principals (buyer agent, provider SDK, evaluator, CI) belong to one org and get tokens of
 *     at most 15 minutes with an explicit scope list
 * The tenant is always derived from authenticated membership, never from the request body.
 */

export type OrgKind = "customer" | "provider" | "platform" | "evaluator";
export type Role =
  | "owner"
  | "admin"
  | "member"
  // PRD v2 §19.1 tenant roles (Step 13, ADR-015)
  | "finance_approver"
  | "security_admin"
  | "operator"
  | "provider_manager"
  | "reviewer"
  | "auditor";

export const ROLES: readonly Role[] = [
  "owner",
  "admin",
  "member",
  "finance_approver",
  "security_admin",
  "operator",
  "provider_manager",
  "reviewer",
  "auditor",
];

export const SCOPES = {
  customer: [
    "targets:write",
    "mandates:write",
    "quotes:create",
    "quotes:read",
    "jobs:prepare",
    "jobs:fund",
    "jobs:read",
    "audit:read",
    "policies:write",
    "exports:create",
    "members:write",
  ],
  provider: [
    "registry:write",
    "registry:read",
    "provider:quotes:sign",
    "provider:jobs",
    "jobs:read",
    "audit:read",
    "members:write",
  ],
  platform: ["qualifications:record", "audit:read", "catalog:write"],
  /** An independent evaluator operator (Step 15): registers its keys; the platform activates them. */
  evaluator: ["evaluators:write", "jobs:read", "audit:read", "members:write"],
} as const satisfies Record<OrgKind, readonly string[]>;
export type Scope = (typeof SCOPES)[OrgKind][number] | "principals:write";

/** Members can read and request quotes; only owners and admins change authority or registry state. */
const MEMBER_SCOPES = new Set<Scope>([
  "quotes:create",
  "quotes:read",
  "registry:read",
  "jobs:read",
  "audit:read",
]);

/**
 * PRD v2 §19.1 roles with separation of duties: a security admin manages access and policy but cannot
 * approve spending or fund; a finance approver authorizes spending but cannot change policy or members;
 * an auditor reads and exports evidence under policy but changes nothing; an operator runs day-to-day
 * procurement or delivery without authority over money. Withdrawals stay with the vault's owner wallet,
 * on chain. A role's scopes are always intersected with what its organization kind can have.
 */
const ROLE_SCOPES: Record<Exclude<Role, "owner" | "admin" | "member">, Scope[]> = {
  finance_approver: [
    "mandates:write",
    "quotes:read",
    "jobs:prepare",
    "jobs:fund",
    "jobs:read",
    "audit:read",
  ],
  security_admin: [
    "targets:write",
    "policies:write",
    "members:write",
    "principals:write",
    "audit:read",
    "quotes:read",
    "jobs:read",
    "registry:read",
  ],
  operator: [
    "quotes:create",
    "quotes:read",
    "jobs:prepare",
    "jobs:read",
    "provider:jobs",
    "provider:quotes:sign",
    "registry:read",
  ],
  provider_manager: [
    "registry:write",
    "registry:read",
    "provider:quotes:sign",
    "jobs:read",
    "audit:read",
  ],
  reviewer: ["quotes:read", "jobs:read", "registry:read"],
  auditor: ["audit:read", "jobs:read", "quotes:read", "registry:read", "exports:create"],
};

export function scopesForRole(kind: OrgKind, role: Role): Set<Scope> {
  const all = new Set<Scope>(SCOPES[kind]);
  if (role === "member") return new Set([...all].filter((s) => MEMBER_SCOPES.has(s)));
  if (role === "owner" || role === "admin") {
    all.add("principals:write");
    return all;
  }
  return new Set(ROLE_SCOPES[role].filter((s) => all.has(s) || s === "principals:write"));
}

export interface Principal {
  id: string;
  kind: "human" | "service";
  /** Set for service principals (their one org). Humans choose an org per request. */
  orgId: string | null;
  /** Service principals only. */
  scopes: Set<Scope>;
}

export interface Tenant {
  orgId: string;
  orgKind: OrgKind;
  principalId: string;
  scopes: Set<Scope>;
}

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal | null;
    /** The tenant the request acted as, once `requireTenant` resolved it (used to audit denials). */
    tenant: Tenant | null;
  }
}

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

/** 256-bit random opaque token with a type prefix for log hygiene and secret scanning. */
export function newToken(prefix: "fs" | "ft" | "fk"): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

export function secretsEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function issueToken(
  db: Db,
  principalId: string,
  kind: "session" | "service",
  ttlSeconds: number,
  scopes: string[] = [],
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken(kind === "session" ? "fs" : "ft");
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  await db`INSERT INTO access_tokens (token_hash, principal_id, kind, scopes, expires_at)
           VALUES (${hashToken(token)}, ${principalId}, ${kind}, ${scopes}, ${expiresAt})`;
  return { token, expiresAt };
}

/** Resolves the bearer token, if any. Invalid, expired or revoked tokens are treated as absent. */
export async function resolvePrincipal(db: Db, authorization: string | undefined) {
  if (!authorization?.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length).trim();
  if (token.length < 10 || token.length > 200) return null;
  const rows = await db<
    { id: string; kind: "human" | "service"; org_id: string | null; scopes: string[] }[]
  >`SELECT p.id, p.kind, p.org_id, t.scopes
      FROM access_tokens t JOIN principals p ON p.id = t.principal_id
     WHERE t.token_hash = ${hashToken(token)} AND t.revoked_at IS NULL AND t.expires_at > now()
       AND p.revoked_at IS NULL`;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    orgId: row.org_id,
    scopes: new Set(row.scopes as Scope[]),
  } satisfies Principal;
}

export function requirePrincipal(req: FastifyRequest): Principal {
  if (!req.principal) throw new FedoraError("AUTH_REQUIRED", "authentication required");
  return req.principal;
}

export function requireHuman(req: FastifyRequest): Principal {
  const p = requirePrincipal(req);
  if (p.kind !== "human") throw new FedoraError("FORBIDDEN", "this action needs a signed-in human");
  return p;
}

/**
 * Resolves the organization the caller acts for and checks a scope. A service principal acts for its
 * own org. A human with several memberships names one in the `Fedora-Org` header; the membership is
 * checked here, so the header can only select among orgs the caller already belongs to.
 */
export async function requireTenant(
  db: Db,
  req: FastifyRequest,
  scope: Scope,
  orgKind?: OrgKind,
): Promise<Tenant> {
  const p = requirePrincipal(req);
  let tenant: Tenant;
  if (p.kind === "service") {
    const [org] = await db<
      { kind: OrgKind }[]
    >`SELECT kind FROM organizations WHERE id = ${p.orgId}`;
    if (!org || !p.orgId) throw new FedoraError("AUTH_REQUIRED", "authentication required");
    tenant = { orgId: p.orgId, orgKind: org.kind, principalId: p.id, scopes: p.scopes };
  } else {
    const header = req.headers["fedora-org"];
    const selected = typeof header === "string" ? header : undefined;
    const rows = await db<{ org_id: string; role: Role; kind: OrgKind }[]>`
      SELECT m.org_id, m.role, o.kind FROM memberships m JOIN organizations o ON o.id = m.org_id
       WHERE m.principal_id = ${p.id} ${selected ? db`AND m.org_id = ${selected}` : db``}`;
    if (rows.length === 0) {
      throw new FedoraError(
        "FORBIDDEN",
        selected ? "not a member of that organization" : "no organization",
        {
          hint: "create an organization first",
        },
      );
    }
    if (rows.length > 1) {
      throw new FedoraError(
        "VALIDATION_FAILED",
        "several organizations: set the Fedora-Org header",
      );
    }
    const m = rows[0]!;
    tenant = {
      orgId: m.org_id,
      orgKind: m.kind,
      principalId: p.id,
      scopes: scopesForRole(m.kind, m.role),
    };
  }
  if (orgKind && tenant.orgKind !== orgKind) {
    throw new FedoraError("FORBIDDEN", `this action needs a ${orgKind} organization`);
  }
  if (!tenant.scopes.has(scope)) {
    throw new FedoraError("FORBIDDEN", `missing scope ${scope}`);
  }
  req.tenant = tenant;
  return tenant;
}
