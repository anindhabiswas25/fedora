import { createHash } from "node:crypto";
import swagger from "@fastify/swagger";
import { REVIEWED_PROFILES } from "@fedora/catalog";
import { canonicalize, FedoraError, isV1ErrorCode, ulid, v1ErrorCode } from "@fedora/domain";
import { ProfileRegistry } from "@fedora/plugin-sdk";
import { type FedoraAttributes, type Span, safeAttributes, startSpan } from "@fedora/telemetry";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { ArtifactVault, fsBlobStore } from "./artifacts.ts";
import { audit } from "./audit.ts";
import { resolvePrincipal } from "./auth.ts";
import type { Chain } from "./chain.ts";
import type { Config } from "./config.ts";
import type { Sql } from "./db.ts";
import { auditRoutes } from "./modules/audit.ts";
import { identityRoutes } from "./modules/identity.ts";
import { jobRoutes } from "./modules/jobs.ts";
import { mandateRoutes } from "./modules/mandates.ts";
import { providerJobRoutes } from "./modules/provider-jobs.ts";
import { qualificationTrialRoutes } from "./modules/qualification-trials.ts";
import { quoteRoutes } from "./modules/quotes.ts";
import { registryRoutes } from "./modules/registry.ts";
import { targetRoutes } from "./modules/targets.ts";
import { enterpriseRoutes } from "./modules/v2-enterprise.ts";
import { jobsV2Routes } from "./modules/v2-jobs.ts";
import { networkRoutes } from "./modules/v2-network.ts";
import { operationsRoutes } from "./modules/v2-operations.ts";
import { registryV2Routes } from "./modules/v2-registry.ts";
import { reviewRoutes } from "./modules/v2-reviews.ts";
import { sealedRoutes } from "./modules/v2-sealed.ts";
import { ajv, registerSharedSchemas } from "./schemas.ts";

export interface Deps {
  config: Config;
  sql: Sql;
  chain: Chain;
  /** Injectable clock (Unix seconds) for deterministic tests. */
  now?: () => number;
  /** Encrypted evidence store; built from config when omitted. */
  artifacts?: ArtifactVault;
  /** Reviewed profile plugins v2 quotes may use; the reviewed list (@fedora/catalog) when omitted. */
  profiles?: ProfileRegistry;
}

export interface AppContext extends Required<Deps> {}

declare module "fastify" {
  interface FastifyRequest {
    idempotency: { route: string; principalId: string; key: string } | null;
  }
  interface FastifyContextConfig {
    /**
     * Unauthenticated routes (the sign-in steps). Every other route answers AUTH_REQUIRED before its
     * input is validated, so anonymous callers learn nothing about request schemas. Public routes take
     * no Idempotency-Key: they are single-use by construction.
     */
    public?: boolean;
  }
}

const IN_PROGRESS_TAKEOVER_SECONDS = 60;

export async function buildApp(deps: Deps): Promise<FastifyInstance> {
  const ctx: AppContext = {
    now: () => Math.floor(Date.now() / 1000),
    artifacts: new ArtifactVault(
      deps.config.artifactMasterKey,
      fsBlobStore(deps.config.artifactDir),
    ),
    profiles: new ProfileRegistry(REVIEWED_PROFILES.map((p) => p.plugin) as never),
    ...deps,
  };
  const app = Fastify({
    logger: {
      level: deps.config.logLevel,
      redact: ["req.headers.authorization", "req.headers.cookie", "*.clientSecret", "*.token"],
    },
    genReqId: () => `req_${ulid()}`,
    requestIdHeader: false,
    bodyLimit: 256 * 1024,
    // Presigned artifact links carry a signed token as a path segment (/v1/artifacts/:token),
    // well past Fastify's default of 100 characters.
    routerOptions: { maxParamLength: 1024 },
  });

  // Strict JSON Schema 2020-12 validation for every route, sharing the frozen Step 1 schemas.
  app.setValidatorCompiler(({ schema, httpPart }) => ajv.compile(schema, httpPart));
  // Responses are serialized as-is; response schemas exist for documentation only.
  app.setSerializerCompiler(() => (data) => JSON.stringify(data));
  registerSharedSchemas(app);

  // Many HTTP clients send `content-type: application/json` with an empty body on bodyless POSTs.
  // Treat that as no body instead of a 400; malformed JSON is still rejected.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    if (body === "") return done(null, undefined);
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new FedoraError("VALIDATION_FAILED", "request body is not valid JSON"), undefined);
    }
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Fedora API",
        version: "1.0.0",
        description:
          "Fedora control plane (PRD §21). All amounts are integer base-unit strings. Mutations take an " +
          "Idempotency-Key header. Errors use the shared error object.",
      },
      components: {
        securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      },
      security: [{ bearer: [] }],
    },
    refResolver: {
      buildLocalReference: (json, _base, _frag, i) =>
        String(json.$id ?? `def-${i}`).replace(/[^A-Za-z0-9_.-]/g, "_"),
    },
  });

  app.decorateRequest("principal", null);
  app.decorateRequest("tenant", null);
  app.decorateRequest("idempotency", null);

  // Plan Step 16: one span per request, correlated by request id and by the ids in its path and answer.
  app.addHook("onRequest", async (req) => {
    requestSpans.set(
      req,
      startSpan(`${req.method} ${req.routeOptions.url ?? "unmatched"}`, {
        "http.request.method": req.method,
        "http.route": req.routeOptions.url ?? "unmatched",
        "fedora.correlation_id": req.id,
        ...idAttributes((req.params ?? {}) as Record<string, unknown>),
      }),
    );
  });
  app.addHook("onSend", async (req, reply, payload) => {
    const span = requestSpans.get(req);
    if (span && typeof payload === "string" && payload.length < 65_536 && payload.startsWith("{")) {
      try {
        span.setAttributes(safeAttributes(idAttributes(JSON.parse(payload))));
      } catch {
        // not JSON: nothing to correlate
      }
    }
    return payload;
  });
  app.addHook("onResponse", async (req, reply) => {
    const span = requestSpans.get(req);
    if (!span) return;
    requestSpans.delete(req);
    span.setAttributes(
      safeAttributes({
        "http.response.status_code": reply.statusCode,
        "fedora.org_id": req.tenant?.orgId ?? null,
      }),
    );
    if (reply.statusCode >= 500) span.setStatus({ code: 2 });
    span.end();
  });

  app.addHook("onRequest", async (req, reply) => {
    reply.header("x-request-id", req.id);
    req.principal = await resolvePrincipal(deps.sql, req.headers.authorization);
    const isRoute = req.routeOptions.url !== undefined;
    if (isRoute && !req.routeOptions.config.public && !req.principal) {
      throw new FedoraError("AUTH_REQUIRED", "authentication required");
    }
  });

  app.addHook("preHandler", async (req, reply) => {
    if (req.method !== "POST" || req.routeOptions.config.public || !req.principal) return;
    const key = req.headers["idempotency-key"];
    if (typeof key !== "string" || key.length === 0 || key.length > 255) {
      throw new FedoraError("VALIDATION_FAILED", "Idempotency-Key header is required on mutations");
    }
    const route = `POST ${req.url.split("?")[0]}`;
    const requestHash = createHash("sha256")
      .update(canonicalize(req.body ?? null))
      .digest("hex");
    const inserted = await deps.sql`
      INSERT INTO idempotency_keys (principal_id, route, key, request_hash, status)
      VALUES (${req.principal.id}, ${route}, ${key}, ${requestHash}, 'IN_PROGRESS')
      ON CONFLICT DO NOTHING RETURNING key`;
    if (inserted.length === 0) {
      const [row] = await deps.sql<
        {
          request_hash: string;
          status: string;
          response_status: number | null;
          response_body: unknown;
          age: number;
        }[]
      >`SELECT request_hash, status, response_status, response_body,
               extract(epoch FROM now() - created_at)::int AS age
          FROM idempotency_keys WHERE principal_id = ${req.principal.id} AND route = ${route} AND key = ${key}`;
      if (!row) throw new FedoraError("STATE_CONFLICT", "idempotency record vanished; retry");
      if (row.request_hash !== requestHash) {
        throw new FedoraError(
          "IDEMPOTENCY_CONFLICT",
          "Idempotency-Key was already used with a different body",
        );
      }
      if (row.status === "COMPLETED") {
        reply.header("idempotent-replayed", "true");
        return reply.code(row.response_status ?? 200).send(row.response_body);
      }
      if (row.age < IN_PROGRESS_TAKEOVER_SECONDS) {
        throw new FedoraError(
          "IDEMPOTENCY_CONFLICT",
          "a request with this Idempotency-Key is still in progress",
          {
            inProgress: true,
          },
        );
      }
      // A crashed attempt left the key in progress: take it over.
    }
    req.idempotency = { route, principalId: req.principal.id, key };
  });

  app.addHook("onSend", async (req, reply, payload) => {
    const idem = req.idempotency;
    if (!idem) return payload;
    req.idempotency = null;
    if (reply.statusCode >= 500) {
      // Server faults are not cached: the client may retry with the same key.
      await deps.sql`DELETE FROM idempotency_keys
                      WHERE principal_id = ${idem.principalId} AND route = ${idem.route} AND key = ${idem.key}`;
    } else {
      const body =
        typeof payload === "string" && payload.length > 0
          ? redactSecrets(JSON.parse(payload))
          : null;
      await deps.sql`UPDATE idempotency_keys
                        SET status = 'COMPLETED', response_status = ${reply.statusCode},
                            response_body = ${deps.sql.json(body as never)}
                      WHERE principal_id = ${idem.principalId} AND route = ${idem.route} AND key = ${idem.key}`;
    }
    return payload;
  });

  app.setErrorHandler(async (err, req, reply) => {
    if (err instanceof FedoraError) {
      if (err.code === "NOT_FOUND" && req.tenant) await auditNotVisible(deps.sql, req);
      // /v1 keeps its frozen error vocabulary: a v2-only code reaching it is answered with its v1 equivalent.
      const out =
        req.url.startsWith("/v1/") && !isV1ErrorCode(err.code)
          ? new FedoraError(v1ErrorCode(err.code), err.message, err.details)
          : err;
      return reply.code(out.status).send(out.toErrorObject(req.id));
    }
    const e = err as {
      validation?: { instancePath?: string; message?: string }[];
      statusCode?: number;
      code?: string;
    };
    if (e.validation) {
      const issues = e.validation.map((v) => ({
        path: v.instancePath ?? "",
        message: v.message ?? "invalid",
      }));
      return reply.code(400).send(
        new FedoraError("VALIDATION_FAILED", "request does not match the schema", {
          issues,
        }).toErrorObject(req.id),
      );
    }
    if (typeof e.statusCode === "number" && e.statusCode >= 400 && e.statusCode < 500) {
      const code =
        e.statusCode === 401
          ? "AUTH_REQUIRED"
          : e.statusCode === 404
            ? "NOT_FOUND"
            : "VALIDATION_FAILED";
      // A body over the route's limit keeps its own status (413, as documented), not a generic 400.
      const status =
        code === "VALIDATION_FAILED" ? (e.statusCode === 413 ? 413 : 400) : e.statusCode;
      // Framework error codes (e.g. FST_ERR_CTP_INVALID_MEDIA_TYPE) are constants, safe to return.
      const details =
        typeof e.code === "string" && /^FST_[A-Z_]+$/.test(e.code) ? { reason: e.code } : undefined;
      return reply
        .code(status)
        .send(new FedoraError(code, "malformed request", details).toErrorObject(req.id));
    }
    req.log.error({ err }, "unhandled error");
    return reply
      .code(500)
      .send(new FedoraError("INTERNAL_ERROR", "internal error; retry later").toErrorObject(req.id));
  });

  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send(new FedoraError("NOT_FOUND", "no such route").toErrorObject(req.id)),
  );

  await app.register(
    async (v1) => {
      await identityRoutes(v1, ctx);
      await registryRoutes(v1, ctx);
      await targetRoutes(v1, ctx);
      await mandateRoutes(v1, ctx);
      await quoteRoutes(v1, ctx);
      await jobRoutes(v1, ctx);
      await providerJobRoutes(v1, ctx);
      await qualificationTrialRoutes(v1, ctx);
      await auditRoutes(v1, ctx);
    },
    { prefix: "/v1" },
  );

  // ADR-010 §7: /v2 sits beside /v1; /v1 is served unchanged.
  await app.register(
    async (v2) => {
      await registryV2Routes(v2, ctx);
      await quoteRoutes(v2, ctx, "2.0");
      await jobRoutes(v2, ctx, "2.0");
      await providerJobRoutes(v2, ctx, "2.0");
      await jobsV2Routes(v2, ctx);
      await sealedRoutes(v2, ctx);
      await reviewRoutes(v2, ctx);
      await operationsRoutes(v2, ctx);
      await enterpriseRoutes(v2, ctx);
      await networkRoutes(v2, ctx);
      await targetRoutes(v2, ctx, "2.0");
    },
    { prefix: "/v2" },
  );

  app.get("/healthz", { config: { public: true }, schema: { hide: true } }, async () => ({
    ok: true,
  }));
  return app;
}

/** Response fields that are shown once and must never be persisted (e.g. a new client secret). */
const SECRET_FIELDS = new Set(["clientSecret", "token", "secret", "privateKey", "leaseToken"]);
export const REDACTED = "[redacted: shown once; not stored]";

/**
 * Removes one-time secrets before a response body is cached for idempotent replay. A replay therefore
 * returns the same resource IDs but not the secret; the client must have kept it from the first answer.
 */
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SECRET_FIELDS.has(k) ? REDACTED : redactSecrets(v),
      ]),
    );
  }
  return value;
}

/**
 * T-SEC01: an authenticated tenant asked for something it cannot see. The answer stays a plain 404 (no
 * existence oracle), and the attempt is recorded in the caller's own audit trail. Only route parameters
 * that are identifiers are kept: a presigned artifact token in the path is a secret and is never logged.
 */
async function auditNotVisible(sql: Sql, req: FastifyRequest): Promise<void> {
  const t = req.tenant;
  if (!t) return;
  const params = Object.entries((req.params ?? {}) as Record<string, unknown>)
    .filter(([k, v]) => /Id$/.test(k) && typeof v === "string")
    .map(([k, v]) => [k, String(v).slice(0, 128)]);
  try {
    await audit(sql, {
      orgId: t.orgId,
      actorId: t.principalId,
      action: "resource.access",
      decision: "DENY",
      reason: "NOT_VISIBLE",
      subject: (params[0]?.[1] as string | undefined) ?? req.routeOptions.url ?? "unknown",
      correlationId: req.id,
      metadata: {
        method: req.method,
        route: req.routeOptions.url ?? null,
        params: Object.fromEntries(params),
      },
    });
  } catch (e) {
    // The denial itself must still be answered; a failed audit write is an operational alert.
    req.log.error({ err: e }, "audit write failed for a denied access");
  }
}

const requestSpans = new WeakMap<FastifyRequest, Span>();

/** Path parameters and top-level answer fields that name a correlated object, as span attributes. */
function idAttributes(o: Record<string, unknown>): FedoraAttributes {
  const pick = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : null);
  return {
    "fedora.job_id": pick("jobId"),
    "fedora.quote_id": pick("quoteId"),
    "fedora.intent_id": pick("intentId"),
    "fedora.execution_id": pick("attemptId") ?? pick("executionId"),
    "fedora.tx_hash": pick("txHash"),
    "fedora.category_id": pick("categoryId"),
  };
}

/** Correlation ID for audit/outbox rows: the request ID. */
export function correlationId(req: FastifyRequest): string {
  return req.id;
}
