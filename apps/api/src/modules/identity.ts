import { createHash } from "node:crypto";
import { FedoraError, newId } from "@fedora/domain";
import { isCanonicalSignature } from "@fedora/qday";
import type { FastifyInstance } from "fastify";
import { getAddress, type Hex, recoverMessageAddress } from "viem";
import { createSiweMessage, generateSiweNonce } from "viem/siwe";
import type { AppContext } from "../app.ts";
import { audit } from "../audit.ts";
import {
  hashToken,
  issueToken,
  newToken,
  type OrgKind,
  requireHuman,
  requirePrincipal,
  requireTenant,
  SCOPES,
  secretsEqual,
} from "../auth.ts";
import {
  decodeCursor,
  encodeCursor,
  errors,
  idParam,
  paginationQuery,
  ref,
  signature65,
} from "../schemas.ts";

const CHALLENGE_TTL_SECONDS = 300;

export async function identityRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql, config } = ctx;

  app.post(
    "/auth/wallet/challenge",
    {
      config: { public: true },
      schema: {
        tags: ["identity"],
        summary: "Start wallet sign-in (EIP-4361 message to sign)",
        security: [],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["address"],
          properties: { address: ref.address },
        },
        response: errors(400),
      },
    },
    async (req, reply) => {
      const { address } = req.body as { address: string };
      const nonce = generateSiweNonce();
      const issuedAt = new Date(ctx.now() * 1000);
      const expirationTime = new Date((ctx.now() + CHALLENGE_TTL_SECONDS) * 1000);
      const message = createSiweMessage({
        address: getAddress(address),
        chainId: config.chainId,
        domain: config.authDomain,
        uri: config.authUri,
        nonce,
        version: "1",
        issuedAt,
        expirationTime,
        statement: "Sign in to Fedora. This signature does not move funds.",
      });
      const id = newId("chl");
      await sql`INSERT INTO auth_challenges (id, address, nonce_hash, message, expires_at)
                VALUES (${id}, ${address.toLowerCase()}, ${createHash("sha256").update(nonce).digest()},
                        ${message}, ${expirationTime})`;
      return reply
        .code(201)
        .send({ challengeId: id, message, expiresAt: expirationTime.toISOString() });
    },
  );

  app.post(
    "/auth/wallet/verify",
    {
      config: { public: true },
      schema: {
        tags: ["identity"],
        summary: "Finish wallet sign-in; returns a session token and binds the wallet",
        security: [],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["challengeId", "signature"],
          properties: { challengeId: { type: "string", maxLength: 40 }, signature: signature65 },
        },
        response: errors(400, 401),
      },
    },
    async (req, reply) => {
      const { challengeId, signature } = req.body as { challengeId: string; signature: Hex };
      const denied = () => new FedoraError("AUTH_REQUIRED", "sign-in failed");
      // Single use: consume the challenge atomically before checking the signature.
      const [ch] = await sql<{ address: string; message: string }[]>`
        UPDATE auth_challenges SET used_at = now()
         WHERE id = ${challengeId} AND used_at IS NULL AND expires_at > now()
        RETURNING address, message`;
      if (!ch || !isCanonicalSignature(signature)) throw denied();
      let signer: string;
      try {
        signer = (await recoverMessageAddress({ message: ch.message, signature })).toLowerCase();
      } catch {
        throw denied();
      }
      if (signer !== ch.address) throw denied();

      const result = await sql.begin(async (tx) => {
        const [binding] = await tx<{ principal_id: string }[]>`
          SELECT principal_id FROM wallet_bindings WHERE address = ${signer} AND revoked_at IS NULL`;
        let principalId = binding?.principal_id;
        if (!principalId) {
          principalId = newId("prn");
          await tx`INSERT INTO principals (id, kind, name) VALUES (${principalId}, 'human', ${`wallet ${signer}`})`;
          await tx`INSERT INTO wallet_bindings (id, principal_id, address, chain_id)
                   VALUES (${newId("wb")}, ${principalId}, ${signer}, ${config.chainId})`;
        }
        const session = await issueToken(tx, principalId, "session", config.sessionTtlSeconds);
        await audit(tx, {
          orgId: null,
          actorId: principalId,
          action: "auth.wallet.verified",
          decision: "ALLOW",
          subject: signer,
          correlationId: req.id,
        });
        return { principalId, ...session };
      });
      return reply.code(201).send({
        token: result.token,
        expiresAt: result.expiresAt.toISOString(),
        principalId: result.principalId,
        address: signer,
      });
    },
  );

  app.post(
    "/auth/logout",
    {
      schema: {
        tags: ["identity"],
        summary: "Revoke the bearer token used for this request (sign out)",
        description:
          "The token stops working immediately. With ?allSessions=true, every unexpired wallet session of the " +
          "signed-in human is revoked too (for example after a lost device). Service principals are revoked " +
          "with POST /principals/{id}/revoke instead.",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { allSessions: { type: "boolean", default: false } },
        },
        response: errors(400, 401),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const all = (req.query as { allSessions: boolean }).allSessions;
      if (all && p.kind !== "human") {
        throw new FedoraError("VALIDATION_FAILED", "allSessions applies to wallet sessions only");
      }
      // The onRequest hook resolved the principal from exactly this header, so it is a well-formed bearer.
      const token = (req.headers.authorization ?? "").slice("Bearer ".length).trim();
      const revoked = await sql.begin(async (tx) => {
        const rows = all
          ? await tx`UPDATE access_tokens SET revoked_at = now()
                      WHERE principal_id = ${p.id} AND kind = 'session' AND revoked_at IS NULL
                        AND expires_at > now() RETURNING 1`
          : await tx`UPDATE access_tokens SET revoked_at = now()
                      WHERE token_hash = ${hashToken(token)} AND revoked_at IS NULL RETURNING 1`;
        await audit(tx, {
          orgId: p.orgId,
          actorId: p.id,
          action: all ? "auth.sessions.revoked" : "auth.token.revoked",
          decision: "ALLOW",
          subject: p.id,
          correlationId: req.id,
          metadata: { tokens: rows.length },
        });
        return rows.length;
      });
      return { revoked };
    },
  );

  app.post(
    "/auth/token",
    {
      config: { public: true },
      schema: {
        tags: ["identity"],
        summary: "Exchange a service-principal secret for a short-lived scoped token (≤15 min)",
        security: [],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["principalId", "clientSecret"],
          properties: {
            principalId: { type: "string", maxLength: 40 },
            clientSecret: { type: "string", maxLength: 100 },
          },
        },
        response: errors(400, 401),
      },
    },
    async (req, reply) => {
      const { principalId, clientSecret } = req.body as {
        principalId: string;
        clientSecret: string;
      };
      const [p] = await sql<{ secret_hash: Buffer; scopes: string[] }[]>`
        SELECT secret_hash, scopes FROM principals
         WHERE id = ${principalId} AND kind = 'service' AND revoked_at IS NULL`;
      if (!p || !secretsEqual(p.secret_hash, hashToken(clientSecret))) {
        throw new FedoraError("AUTH_REQUIRED", "invalid client credentials");
      }
      const t = await issueToken(
        sql,
        principalId,
        "service",
        config.serviceTokenTtlSeconds,
        p.scopes,
      );
      return reply
        .code(201)
        .send({ token: t.token, expiresAt: t.expiresAt.toISOString(), scopes: p.scopes });
    },
  );

  app.get(
    "/me",
    {
      schema: {
        tags: ["identity"],
        summary: "The authenticated principal, its wallets and memberships",
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const wallets = await sql<{ address: string }[]>`
        SELECT address FROM wallet_bindings WHERE principal_id = ${p.id} AND revoked_at IS NULL`;
      const memberships = await sql<{ org_id: string; role: string; kind: string; name: string }[]>`
        SELECT m.org_id, m.role, o.kind, o.name FROM memberships m JOIN organizations o ON o.id = m.org_id
         WHERE m.principal_id = ${p.id} ORDER BY m.org_id`;
      return {
        principalId: p.id,
        kind: p.kind,
        orgId: p.orgId,
        scopes: [...p.scopes],
        wallets: wallets.map((w) => w.address),
        memberships: memberships.map((m) => ({
          orgId: m.org_id,
          role: m.role,
          kind: m.kind,
          name: m.name,
        })),
      };
    },
  );

  app.post(
    "/organizations",
    {
      schema: {
        tags: ["identity"],
        summary: "Create an organization; the caller becomes its owner",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "kind"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 120 },
            kind: { enum: ["customer", "provider", "evaluator"] },
          },
        },
        response: errors(400, 401, 403, 409),
      },
    },
    async (req, reply) => {
      const p = requireHuman(req);
      const { name, kind } = req.body as { name: string; kind: OrgKind };
      const orgId = newId("org");
      await sql.begin(async (tx) => {
        await tx`INSERT INTO organizations (id, kind, name) VALUES (${orgId}, ${kind}, ${name})`;
        await tx`INSERT INTO memberships (org_id, principal_id, role) VALUES (${orgId}, ${p.id}, 'owner')`;
        await audit(tx, {
          orgId,
          actorId: p.id,
          action: "organization.created",
          decision: "ALLOW",
          subject: orgId,
          correlationId: req.id,
          metadata: { kind },
        });
      });
      return reply.code(201).send({ id: orgId, kind, name, role: "owner" });
    },
  );

  app.get(
    "/organizations/:id",
    {
      schema: {
        tags: ["identity"],
        summary: "Read an organization you belong to",
        params: idParam("org"),
        response: errors(401, 404),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const { id } = req.params as { id: string };
      const [org] = await sql<{ id: string; kind: string; name: string; created_at: Date }[]>`
        SELECT o.id, o.kind, o.name, o.created_at FROM organizations o
         WHERE o.id = ${id}
           AND (o.id = ${p.orgId ?? ""}
                OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = o.id AND m.principal_id = ${p.id}))`;
      // Unknown and cross-tenant look the same (PRD §21).
      if (!org) throw new FedoraError("NOT_FOUND", "organization not found");
      return {
        id: org.id,
        kind: org.kind,
        name: org.name,
        createdAt: org.created_at.toISOString(),
      };
    },
  );

  app.post(
    "/principals",
    {
      schema: {
        tags: ["identity"],
        summary: "Create a service principal (agent, provider SDK, CI); the secret is shown once",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "scopes"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 80 },
            scopes: {
              type: "array",
              minItems: 1,
              maxItems: 16,
              uniqueItems: true,
              items: { type: "string" },
            },
          },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "principals:write");
      const { name, scopes } = req.body as { name: string; scopes: string[] };
      // A principal never gets more than its creator holds (no escalation through service principals).
      const allowed = new Set<string>(SCOPES[t.orgKind]);
      const bad = scopes.filter((s) => !allowed.has(s) || !t.scopes.has(s as never));
      if (bad.length > 0) {
        throw new FedoraError(
          "VALIDATION_FAILED",
          "scopes not available to this organization or caller",
          {
            scopes: bad,
          },
        );
      }
      const id = newId("prn");
      const secret = newToken("fk");
      await sql.begin(async (tx) => {
        await tx`INSERT INTO principals (id, kind, org_id, name, scopes, secret_hash)
                 VALUES (${id}, 'service', ${t.orgId}, ${name}, ${scopes}, ${hashToken(secret)})`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "principal.created",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
          metadata: { scopes },
        });
      });
      return reply.code(201).send({ principalId: id, name, scopes, clientSecret: secret });
    },
  );

  app.get(
    "/principals",
    {
      schema: {
        tags: ["identity"],
        summary:
          "Service principals of the caller's organization, newest first (secrets are never returned)",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { ...paginationQuery, includeRevoked: { type: "boolean", default: false } },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "principals:write");
      const q = req.query as { cursor?: string; limit: number; includeRevoked: boolean };
      const before = decodeCursor(q.cursor);
      const rows = await sql<
        { id: string; name: string; scopes: string[]; created_at: Date; revoked_at: Date | null }[]
      >`SELECT id, name, scopes, created_at, revoked_at FROM principals
         WHERE org_id = ${t.orgId} AND kind = 'service'
           ${q.includeRevoked ? sql`` : sql`AND revoked_at IS NULL`}
           ${before ? sql`AND id < ${before}` : sql``}
         ORDER BY id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map((r) => ({
          principalId: r.id,
          name: r.name,
          scopes: r.scopes,
          createdAt: r.created_at.toISOString(),
          revokedAt: r.revoked_at?.toISOString() ?? null,
        })),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.post(
    "/principals/:id/revoke",
    {
      schema: {
        tags: ["identity"],
        summary: "Revoke a service principal and all its tokens immediately",
        params: idParam("prn"),
        response: errors(401, 403, 404),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "principals:write");
      const { id } = req.params as { id: string };
      await sql.begin(async (tx) => {
        const rows = await tx`UPDATE principals SET revoked_at = coalesce(revoked_at, now())
                               WHERE id = ${id} AND org_id = ${t.orgId} AND kind = 'service' RETURNING id`;
        if (rows.length === 0) throw new FedoraError("NOT_FOUND", "principal not found");
        await tx`UPDATE access_tokens SET revoked_at = now() WHERE principal_id = ${id} AND revoked_at IS NULL`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "principal.revoked",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
        });
      });
      return { principalId: id, revoked: true };
    },
  );
}
