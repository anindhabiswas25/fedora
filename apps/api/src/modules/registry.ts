import { randomBytes } from "node:crypto";
import {
  canonicalize,
  canTransitionProvider,
  FedoraError,
  newId,
  type ProviderServiceState,
  ulid,
} from "@fedora/domain";
import { EndpointDenied, safeGet, validateEndpointUrl } from "@fedora/netguard";
import { checkEligibility, type DataClass, rankCandidates } from "@fedora/policy";
import { isCanonicalSignature, serviceVersionHash } from "@fedora/qday";
import type { ServiceManifest } from "@fedora/schemas";
import type { FastifyInstance } from "fastify";
import { type Hex, keccak256, recoverMessageAddress, toBytes } from "viem";
import type { AppContext } from "../app.ts";
import { audit, outbox } from "../audit.ts";
import { requirePrincipal, requireTenant } from "../auth.ts";
import { loadCatalog, publicEntry } from "../catalog.ts";
import { backfillV1 } from "../catalog-registry.ts";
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

const CHALLENGE_TTL_SECONDS = 3600;
/** States in which a version has been published and its manifest is public to authenticated callers. */
const PUBLISHED_STATES = new Set(["ACTIVE", "SUSPENDED", "EXPIRED", "RETIRED"]);

/** Provider registry (PRD §07): identity, endpoint proof, immutable manifests, qualification, publish. */
export async function registryRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql, config } = ctx;

  const providerOf = async (db: Db, orgId: string, providerId?: string) => {
    const [p] = await db<{ id: string; display_name: string }[]>`
      SELECT id, display_name FROM providers
       WHERE org_id = ${orgId} ${providerId ? db`AND id = ${providerId}` : db``}`;
    if (!p) throw new FedoraError("NOT_FOUND", "provider not found");
    return p;
  };

  /** Loads a service version owned by the caller's org, locked for update. */
  const ownVersion = async (db: Db, orgId: string, id: string) => {
    const [v] = await db<{ id: string; status: ProviderServiceState; row_version: number }[]>`
      SELECT id, status, row_version FROM service_versions
       WHERE id = ${id} AND org_id = ${orgId} AND schema_version = '1.0' FOR UPDATE`;
    if (!v) throw new FedoraError("NOT_FOUND", "service version not found");
    return v;
  };

  const transition = async (
    db: Db,
    v: { id: string; status: ProviderServiceState; row_version: number },
    to: ProviderServiceState,
    extra = db``,
  ) => {
    if (!canTransitionProvider(v.status, to)) {
      throw new FedoraError("STATE_CONFLICT", `cannot move from ${v.status} to ${to}`, {
        status: v.status,
      });
    }
    const rows =
      await db`UPDATE service_versions SET status = ${to}, row_version = row_version + 1 ${extra}
                           WHERE id = ${v.id} AND row_version = ${v.row_version} RETURNING id`;
    if (rows.length === 0)
      throw new FedoraError("STATE_CONFLICT", "service version changed concurrently");
  };

  app.post(
    "/providers",
    {
      schema: {
        tags: ["registry"],
        summary: "Register the provider profile for this provider organization",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["displayName"],
          properties: { displayName: { type: "string", minLength: 1, maxLength: 120 } },
        },
        response: errors(400, 401, 403, 409),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { displayName } = req.body as { displayName: string };
      const id = newId("prv");
      await sql.begin(async (tx) => {
        const rows =
          await tx`INSERT INTO providers (id, org_id, display_name) VALUES (${id}, ${t.orgId}, ${displayName})
                              ON CONFLICT (org_id) DO NOTHING RETURNING id`;
        if (rows.length === 0) {
          // The caller's own organization: naming its provider lets a client resume a registration.
          const [existing] = await tx<
            { id: string }[]
          >`SELECT id FROM providers WHERE org_id = ${t.orgId}`;
          throw new FedoraError("STATE_CONFLICT", "this organization already has a provider", {
            providerId: existing?.id,
          });
        }
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "provider.registered",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
        });
      });
      return reply.code(201).send({ id, orgId: t.orgId, displayName, firstParty: false });
    },
  );

  app.post(
    "/providers/:id/challenge",
    {
      schema: {
        tags: ["registry"],
        summary: "Start endpoint ownership proof: serve the token at the returned HTTPS URL",
        params: idParam("prv"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["endpoint"],
          properties: { endpoint: { type: "string", maxLength: 2048 } },
        },
        response: errors(400, 401, 403, 404),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id } = req.params as { id: string };
      const provider = await providerOf(sql, t.orgId, id);
      let url: URL;
      try {
        url = validateEndpointUrl((req.body as { endpoint: string }).endpoint, {
          allowedHosts: config.providerAllowedHosts,
        });
      } catch (e) {
        if (e instanceof EndpointDenied) {
          throw new FedoraError("FORBIDDEN", "endpoint not allowed", { reason: e.reason });
        }
        throw e;
      }
      const challengeId = `chl_${ulid()}`;
      const token = `fedora-verify-${randomBytes(24).toString("base64url")}`;
      const expiresAt = new Date((ctx.now() + CHALLENGE_TTL_SECONDS) * 1000);
      await sql`INSERT INTO endpoint_challenges (id, org_id, provider_id, origin, token, expires_at)
                VALUES (${challengeId}, ${t.orgId}, ${provider.id}, ${url.origin}, ${token}, ${expiresAt})`;
      return reply.code(201).send({
        challengeId,
        origin: url.origin,
        url: `${url.origin}/.well-known/fedora-challenge/${challengeId}`,
        token,
        expiresAt: expiresAt.toISOString(),
        instructions: "Serve the token as the plain-text body (HTTP 200) at url, then call verify.",
      });
    },
  );

  app.post(
    "/providers/:id/challenge/:challengeId/verify",
    {
      schema: {
        tags: ["registry"],
        summary: "Fetch the challenge URL (SSRF-guarded) and record the endpoint as verified",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["id", "challengeId"],
          properties: {
            id: idParam("prv").properties.id,
            challengeId: idParam("chl").properties.id,
          },
        },
        response: errors(401, 403, 404, 409, 422),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id, challengeId } = req.params as { id: string; challengeId: string };
      const provider = await providerOf(sql, t.orgId, id);
      const [ch] = await sql<
        { origin: string; token: string; expires_at: Date; verified_at: Date | null }[]
      >`
        SELECT origin, token, expires_at, verified_at FROM endpoint_challenges
         WHERE id = ${challengeId} AND provider_id = ${provider.id} AND org_id = ${t.orgId}`;
      if (!ch) throw new FedoraError("NOT_FOUND", "challenge not found");
      if (ch.verified_at) return { challengeId, origin: ch.origin, verified: true };
      if (ch.expires_at.getTime() <= Date.now())
        throw new FedoraError("DEADLINE_EXPIRED", "challenge expired");

      let failure: string | null = null;
      try {
        const res = await safeGet(`${ch.origin}/.well-known/fedora-challenge/${challengeId}`, {
          allowedHosts: config.providerAllowedHosts,
          devRoutes: config.devProviderRoutes,
        });
        if (res.status !== 200) failure = `HTTP_${res.status}`;
        else if (res.body.trim() !== ch.token) failure = "TOKEN_MISMATCH";
      } catch (e) {
        if (!(e instanceof EndpointDenied)) throw e;
        failure = e.reason;
      }
      if (failure) {
        await sql.begin(async (tx) => {
          await tx`UPDATE endpoint_challenges SET failure = ${failure} WHERE id = ${challengeId}`;
          await audit(tx, {
            orgId: t.orgId,
            actorId: t.principalId,
            action: "provider.endpoint.verify",
            decision: "DENY",
            reason: failure!,
            subject: ch.origin,
            correlationId: req.id,
          });
        });
        throw new FedoraError("EVIDENCE_MISMATCH", "endpoint proof failed", { reason: failure });
      }
      await sql.begin(async (tx) => {
        // Another challenge for the same origin may already be verified; keep one verified row.
        await tx`UPDATE endpoint_challenges SET verified_at = now(), failure = NULL
                  WHERE id = ${challengeId}
                    AND NOT EXISTS (SELECT 1 FROM endpoint_challenges
                                     WHERE provider_id = ${provider.id} AND origin = ${ch.origin} AND verified_at IS NOT NULL)`;
        const drafts = await tx<
          { id: string; status: ProviderServiceState; row_version: number; endpoint: string }[]
        >`
          SELECT id, status, row_version, endpoint FROM service_versions
           WHERE org_id = ${t.orgId} AND status = 'DRAFT' AND endpoint IS NOT NULL FOR UPDATE`;
        for (const d of drafts) {
          if (new URL(d.endpoint).origin === ch.origin)
            await transition(tx, d, "ENDPOINT_VERIFIED");
        }
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "provider.endpoint.verify",
          decision: "ALLOW",
          subject: ch.origin,
          correlationId: req.id,
        });
      });
      return { challengeId, origin: ch.origin, verified: true };
    },
  );

  app.post(
    "/services",
    {
      schema: {
        tags: ["registry"],
        summary: "Create a service; versions are published under it",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["slug", "capability"],
          properties: {
            slug: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" },
            capability: { enum: ["api_validation", "browser_validation"] },
          },
        },
        response: errors(400, 401, 403, 404, 409),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { slug, capability } = req.body as { slug: string; capability: string };
      const provider = await providerOf(sql, t.orgId);
      const id = newId("svc");
      const rows = await sql`INSERT INTO services (id, org_id, provider_id, slug, capability)
                             VALUES (${id}, ${t.orgId}, ${provider.id}, ${slug}, ${capability})
                             ON CONFLICT (provider_id, slug) DO NOTHING RETURNING id`;
      if (rows.length === 0)
        throw new FedoraError("STATE_CONFLICT", "a service with this slug exists");
      return reply.code(201).send({ id, providerId: provider.id, slug, capability });
    },
  );

  app.post(
    "/services/:id/versions",
    {
      schema: {
        tags: ["registry"],
        summary: "Publish an immutable, signed manifest version",
        description:
          "signature = EIP-191 personal_sign by manifest.payoutAddress over the 32 raw bytes of " +
          "serviceVersionHash = keccak256(JCS(manifest)). Versions must increase (semver).",
        params: idParam("svc"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["manifest", "signature"],
          properties: { manifest: ref.manifest, signature: signature65 },
        },
        response: errors(400, 401, 403, 404, 409, 422),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id } = req.params as { id: string };
      const { manifest, signature } = req.body as { manifest: ServiceManifest; signature: Hex };
      const provider = await providerOf(sql, t.orgId);
      const [svc] = await sql<{ capability: string }[]>`
        SELECT capability FROM services WHERE id = ${id} AND org_id = ${t.orgId}`;
      if (!svc) throw new FedoraError("NOT_FOUND", "service not found");

      const issues: string[] = [];
      if (manifest.serviceId !== id) issues.push("serviceId must equal the service ID");
      if (manifest.providerId !== provider.id)
        issues.push("providerId must equal your provider ID");
      if (manifest.capability !== svc.capability)
        issues.push("capability must equal the service capability");
      try {
        validateEndpointUrl(manifest.endpoint, { allowedHosts: config.providerAllowedHosts });
      } catch (e) {
        if (e instanceof EndpointDenied) issues.push(`endpoint not allowed: ${e.reason}`);
        else throw e;
      }
      if (issues.length > 0)
        throw new FedoraError("VALIDATION_FAILED", "manifest does not fit this service", {
          issues,
        });

      const hash = serviceVersionHash(manifest);
      if (!isCanonicalSignature(signature))
        throw new FedoraError("VALIDATION_FAILED", "non-canonical signature");
      const signer = await recoverMessageAddress({ message: { raw: hash }, signature });
      if (signer.toLowerCase() !== manifest.payoutAddress.toLowerCase()) {
        throw new FedoraError("VALIDATION_FAILED", "signature is not from the payout address", {
          issues: ["the payout address must sign the manifest (it is also the P0 quote signer)"],
        });
      }
      const [major, minor, patch] = manifest.version.split(".").map(Number) as [
        number,
        number,
        number,
      ];
      const versionId = newId("sv");
      const origin = new URL(manifest.endpoint).origin;

      const status = await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
        const [latest] = await tx<
          { version: string; version_major: number; version_minor: number; version_patch: number }[]
        >`
          SELECT version, version_major, version_minor, version_patch FROM service_versions
           WHERE service_id = ${id} ORDER BY version_major DESC, version_minor DESC, version_patch DESC LIMIT 1`;
        if (latest) {
          const newer =
            major !== latest.version_major
              ? major > latest.version_major
              : minor !== latest.version_minor
                ? minor > latest.version_minor
                : patch > latest.version_patch;
          if (!newer) {
            throw new FedoraError(
              "STATE_CONFLICT",
              `version must be greater than ${latest.version}`,
              {
                latest: latest.version,
              },
            );
          }
        }
        const [verified] = await tx`SELECT 1 FROM endpoint_challenges
                                     WHERE provider_id = ${provider.id} AND origin = ${origin} AND verified_at IS NOT NULL`;
        const initial: ProviderServiceState = verified ? "ENDPOINT_VERIFIED" : "DRAFT";
        const inserted = await tx`
          INSERT INTO service_versions (id, org_id, service_id, version, version_major, version_minor, version_patch,
                                        manifest, manifest_jcs, service_version_hash, manifest_signature,
                                        payout_address, price_base_units, endpoint, status)
          VALUES (${versionId}, ${t.orgId}, ${id}, ${manifest.version}, ${major}, ${minor}, ${patch},
                  ${tx.json(manifest as never)}, ${canonicalize(manifest)}, ${hash}, ${signature.toLowerCase()},
                  ${manifest.payoutAddress.toLowerCase()}, ${manifest.priceBaseUnits}, ${manifest.endpoint}, ${initial})
          ON CONFLICT (service_version_hash) DO NOTHING RETURNING id`;
        if (inserted.length === 0)
          throw new FedoraError("STATE_CONFLICT", "this exact manifest is already registered");
        await backfillV1(tx, versionId); // ADR-010 §8: link a verified API-replay version to software.api
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "service_version.created",
          decision: "ALLOW",
          subject: versionId,
          correlationId: req.id,
          metadata: { serviceVersionHash: hash, version: manifest.version, status: initial },
        });
        return initial;
      });
      return reply.code(201).send({
        id: versionId,
        serviceId: id,
        version: manifest.version,
        serviceVersionHash: hash,
        status,
        ...(status === "DRAFT"
          ? { next: `prove ${origin} with POST /v1/providers/${provider.id}/challenge` }
          : {}),
      });
    },
  );

  app.get(
    "/service-versions/:id",
    {
      schema: {
        tags: ["registry"],
        summary: "Read a service version (manifest, status, qualification summary)",
        description:
          "Published versions (ACTIVE, and later states) are visible to any authenticated caller so buyers " +
          "can inspect exact terms. Unpublished versions are visible only to the provider and the platform.",
        params: idParam("sv"),
        response: errors(401, 404),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const { id } = req.params as { id: string };
      const [row] = await loadCatalog(sql, { serviceVersionId: id });
      if (!row) throw new FedoraError("NOT_FOUND", "service version not found");
      if (!PUBLISHED_STATES.has(row.status)) {
        // Drafts and versions under qualification: only the owning provider org and the platform.
        const [allowed] = await sql`
          SELECT 1 FROM organizations o
           WHERE (o.id = ${row.orgId} OR o.kind = 'platform')
             AND (o.id = ${p.orgId ?? ""}
                  OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = o.id AND m.principal_id = ${p.id}))`;
        if (!allowed) throw new FedoraError("NOT_FOUND", "service version not found");
      }
      return { ...publicEntry(row), manifest: row.manifest };
    },
  );

  app.post(
    "/service-versions/:id/qualifications",
    {
      schema: {
        tags: ["registry"],
        summary: "Request a qualification run (async; poll GET /qualifications/{id})",
        params: idParam("sv"),
        response: errors(401, 403, 404, 409),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id } = req.params as { id: string };
      const qualificationId = newId("qual");
      const profile = await sql.begin(async (tx) => {
        const v = await ownVersion(tx, t.orgId, id);
        await transition(tx, v, "QUALIFYING");
        const [m] = await tx<{ profile: string }[]>`
          SELECT manifest->>'evaluationProfile' AS profile FROM service_versions WHERE id = ${id}`;
        await tx`INSERT INTO qualifications (id, org_id, service_version_id, profile, status)
                 VALUES (${qualificationId}, ${t.orgId}, ${id}, ${m!.profile}, 'QUALIFYING')`;
        await outbox(tx, {
          orgId: t.orgId,
          type: "qualification.requested",
          payload: { qualificationId, serviceVersionId: id, profile: m!.profile },
          correlationId: req.id,
        });
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "qualification.requested",
          decision: "ALLOW",
          subject: qualificationId,
          correlationId: req.id,
        });
        return m!.profile;
      });
      reply.header("location", `/v1/qualifications/${qualificationId}`);
      return reply
        .code(202)
        .send({ id: qualificationId, serviceVersionId: id, profile, status: "QUALIFYING" });
    },
  );

  app.get(
    "/qualifications/:id",
    {
      schema: {
        tags: ["registry"],
        summary: "Qualification status and report (provider and platform only)",
        params: idParam("qual"),
        response: errors(401, 404),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const { id } = req.params as { id: string };
      const [q] = await sql<
        {
          id: string;
          service_version_id: string;
          profile: string;
          status: string;
          suite_hash: string | null;
          report: unknown;
          report_hash: string | null;
          requested_at: Date;
          completed_at: Date | null;
          expires_at: Date | null;
        }[]
      >`SELECT q.* FROM qualifications q
         WHERE q.id = ${id}
           AND (q.org_id = ${p.orgId ?? ""}
                OR EXISTS (SELECT 1 FROM memberships m WHERE m.principal_id = ${p.id} AND m.org_id = q.org_id)
                OR EXISTS (SELECT 1 FROM organizations o WHERE o.id = ${p.orgId ?? ""} AND o.kind = 'platform'))`;
      if (!q) throw new FedoraError("NOT_FOUND", "qualification not found");
      return {
        id: q.id,
        serviceVersionId: q.service_version_id,
        profile: q.profile,
        status: q.status,
        suiteHash: q.suite_hash,
        report: q.report,
        reportHash: q.report_hash,
        requestedAt: q.requested_at.toISOString(),
        completedAt: q.completed_at?.toISOString() ?? null,
        expiresAt: q.expires_at?.toISOString() ?? null,
      };
    },
  );

  app.get(
    "/qualifications",
    {
      schema: {
        tags: ["registry"],
        summary: "Qualification runs waiting for a result (platform qualification runner only)",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { status: { enum: ["QUALIFYING"] }, ...paginationQuery },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req) => {
      await requireTenant(sql, req, "qualifications:record", "platform");
      const q = req.query as { cursor?: string; limit: number };
      const after = decodeCursor(q.cursor) ?? "";
      const rows = await sql<
        { id: string; service_version_id: string; profile: string; requested_at: Date }[]
      >`
        SELECT id, service_version_id, profile, requested_at FROM qualifications
         WHERE status = 'QUALIFYING' AND id > ${after} ORDER BY id LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map((r) => ({
          id: r.id,
          serviceVersionId: r.service_version_id,
          profile: r.profile,
          status: "QUALIFYING",
          requestedAt: r.requested_at.toISOString(),
        })),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.post(
    "/qualifications/:id/result",
    {
      schema: {
        tags: ["registry"],
        summary: "Record a qualification result (platform qualification runner only)",
        params: idParam("qual"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["status", "suiteHash", "report"],
          properties: {
            status: { enum: ["QUALIFIED", "FAILED"] },
            suiteHash: ref.sha256Label,
            report: {
              type: "object",
              description: "Raw counts only (PRD §19). trials and validDeliveries feed P0 ranking.",
              required: ["trials", "validDeliveries"],
              properties: {
                trials: { type: "integer", minimum: 0 },
                validDeliveries: { type: "integer", minimum: 0 },
              },
            },
          },
        },
        response: errors(400, 401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "qualifications:record", "platform");
      const { id } = req.params as { id: string };
      const body = req.body as {
        status: "QUALIFIED" | "FAILED";
        suiteHash: string;
        report: { trials: number; validDeliveries: number } & Record<string, unknown>;
      };
      if (body.report.validDeliveries > body.report.trials) {
        throw new FedoraError("VALIDATION_FAILED", "validDeliveries cannot exceed trials");
      }
      const reportHash = keccak256(toBytes(canonicalize(body.report)));
      const expiresAt =
        body.status === "QUALIFIED"
          ? new Date((ctx.now() + config.qualificationValiditySeconds) * 1000)
          : null;
      await sql.begin(async (tx) => {
        const [q] = await tx<{ org_id: string; service_version_id: string }[]>`
          UPDATE qualifications SET status = ${body.status}, suite_hash = ${body.suiteHash},
                 report = ${tx.json(body.report as never)}, report_hash = ${reportHash},
                 recorded_by = ${t.principalId}, completed_at = now(), expires_at = ${expiresAt}
           WHERE id = ${id} AND status = 'QUALIFYING' RETURNING org_id, service_version_id`;
        if (!q) throw new FedoraError("STATE_CONFLICT", "qualification is not running");
        const v = await ownVersion(tx, q.org_id, q.service_version_id);
        await transition(tx, v, body.status);
        await outbox(tx, {
          orgId: q.org_id,
          type: "qualification.updated",
          payload: {
            qualificationId: id,
            serviceVersionId: q.service_version_id,
            status: body.status,
            reportHash,
          },
          correlationId: req.id,
        });
        await audit(tx, {
          orgId: q.org_id,
          actorId: t.principalId,
          action: "qualification.recorded",
          decision: "INFO",
          subject: id,
          correlationId: req.id,
          metadata: {
            status: body.status,
            trials: body.report.trials,
            validDeliveries: body.report.validDeliveries,
          },
        });
      });
      return { id, status: body.status, reportHash, expiresAt: expiresAt?.toISOString() ?? null };
    },
  );

  app.post(
    "/service-versions/:id/publish",
    {
      schema: {
        tags: ["registry"],
        summary: "Publish a QUALIFIED version; it becomes ACTIVE and eligible for new work",
        params: idParam("sv"),
        response: errors(401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id } = req.params as { id: string };
      await sql.begin(async (tx) => {
        const v = await ownVersion(tx, t.orgId, id);
        const [q] = await tx`SELECT 1 FROM qualifications
                              WHERE service_version_id = ${id} AND status = 'QUALIFIED' AND expires_at > now()`;
        if (!q)
          throw new FedoraError("STATE_CONFLICT", "no unexpired qualification for this version");
        await transition(tx, v, "ACTIVE", tx`, published_at = now()`);
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "service_version.published",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
        });
      });
      return { id, status: "ACTIVE" };
    },
  );

  app.post(
    "/service-versions/:id/retire",
    {
      schema: {
        tags: ["registry"],
        summary: "Retire a version: no new work; funded jobs keep their snapshot",
        params: idParam("sv"),
        response: errors(401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id } = req.params as { id: string };
      await sql.begin(async (tx) => {
        const v = await ownVersion(tx, t.orgId, id);
        await transition(tx, v, "RETIRED");
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "service_version.retired",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
        });
      });
      return { id, status: "RETIRED" };
    },
  );

  app.get(
    "/services",
    {
      schema: {
        tags: ["procurement"],
        summary:
          "Eligible service versions, filtered first and then ranked deterministically (PRD §10)",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            capability: { enum: ["api_validation", "browser_validation"] },
            profile: { enum: ["api-replay-v1", "browser-replay-v1"] },
            dataClass: { enum: ["public", "internal", "confidential", "restricted"] },
            ...paginationQuery,
          },
        },
        response: errors(400, 401),
      },
    },
    async (req) => {
      requirePrincipal(req);
      const q = req.query as {
        capability?: string;
        profile?: string;
        dataClass?: DataClass;
        cursor?: string;
        limit: number;
      };
      const all = await loadCatalog(sql, {
        activeOnly: true,
        ...(q.capability ? { capability: q.capability } : {}),
      });
      const now = ctx.now();
      const eligible = all.filter(
        (c) =>
          checkEligibility(c, {
            now,
            ...(q.capability ? { capability: q.capability } : {}),
            ...(q.profile ? { evaluationProfile: q.profile } : {}),
            ...(q.dataClass ? { dataClass: q.dataClass } : {}),
          }).eligible,
      );
      const ranked = rankCandidates(eligible);
      const offset = Number(decodeCursor(q.cursor) ?? "0");
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new FedoraError("VALIDATION_FAILED", "bad cursor");
      const page = ranked.slice(offset, offset + q.limit);
      const next = offset + q.limit < ranked.length ? encodeCursor(String(offset + q.limit)) : null;
      return {
        data: page.map((c, i) => ({ rank: offset + i + 1, ...publicEntry(c) })),
        nextCursor: next,
        ranking: "preference, price, observed qualification quality, service ID (PRD §10 P0)",
      };
    },
  );
}
