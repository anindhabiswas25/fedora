import { FedoraError, newId } from "@fedora/domain";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app.ts";
import { audit } from "../audit.ts";
import { requireTenant } from "../auth.ts";
import {
  decodeCursor,
  encodeCursor,
  errors,
  idParam,
  paginationQuery,
  ref,
  refV2,
} from "../schemas.ts";

export interface TargetSuite {
  suiteId: string;
  suiteHash: string;
  profile: string;
}

/**
 * Approved targets (PRD §09). A customer admin registers the staging target and the test suites that
 * may run against it. P0 allows staging or fixture targets only (production = false is enforced by the
 * database as well).
 */
export async function targetRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  version: "1.0" | "2.0" = "1.0",
) {
  // v1 suites name a v1 evaluation profile (frozen enum); v2 suites any registered v2 profile id.
  const suiteProfile = version === "1.0" ? ref.profile : refV2.profileId;
  const { sql } = ctx;

  app.post(
    "/targets",
    {
      schema: {
        tags: ["authority"],
        summary: "Register an approved staging target and its permitted suites",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name", "baseUrl", "revision", "dataClass", "suites"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 120 },
            baseUrl: { type: "string", format: "uri", pattern: "^https?://", maxLength: 2048 },
            revision: ref.sha256Label,
            dataClass: { enum: ["public", "internal", "confidential", "restricted"] },
            production: { const: false, description: "P0 accepts staging/fixture targets only" },
            suites: {
              type: "array",
              minItems: 1,
              maxItems: 20,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["suiteId", "suiteHash", "profile"],
                properties: {
                  suiteId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
                  suiteHash: ref.sha256Label,
                  profile: suiteProfile,
                },
              },
            },
          },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "targets:write", "customer");
      const b = req.body as {
        name: string;
        baseUrl: string;
        revision: string;
        dataClass: string;
        suites: TargetSuite[];
      };
      const ids = new Set(b.suites.map((s) => s.suiteId));
      if (ids.size !== b.suites.length)
        throw new FedoraError("VALIDATION_FAILED", "duplicate suiteId");
      const id = newId("tgt");
      await sql.begin(async (tx) => {
        await tx`INSERT INTO targets (id, org_id, name, base_url, revision, data_class, suites, approved_by)
                 VALUES (${id}, ${t.orgId}, ${b.name}, ${b.baseUrl}, ${b.revision}, ${b.dataClass},
                         ${tx.json(b.suites as never)}, ${t.principalId})`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "target.approved",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
          metadata: { suites: [...ids], dataClass: b.dataClass },
        });
      });
      return reply.code(201).send({ id, ...b, production: false });
    },
  );

  app.get(
    "/targets",
    {
      schema: {
        tags: ["authority"],
        summary: "List the tenant's approved targets (revoked ones only on request)",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { includeRevoked: { type: "boolean", default: false }, ...paginationQuery },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const q = req.query as { includeRevoked: boolean; cursor?: string; limit: number };
      const after = q.cursor ? decodeCursor(q.cursor) : "";
      if (after === null) throw new FedoraError("VALIDATION_FAILED", "bad cursor");
      const rows = await sql<TargetRow[]>`
        SELECT id, name, base_url, revision, data_class, suites, revoked_at FROM targets
         WHERE org_id = ${t.orgId} AND id > ${after} ${q.includeRevoked ? sql`` : sql`AND revoked_at IS NULL`}
         ORDER BY id LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map(targetView),
        nextCursor: rows.length > q.limit ? encodeCursor(page[page.length - 1]?.id ?? "") : null,
      };
    },
  );

  app.get(
    "/targets/:id",
    {
      schema: {
        tags: ["authority"],
        summary: "Read an approved target",
        params: idParam("tgt"),
        response: errors(401, 403, 404),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const { id } = req.params as { id: string };
      const [row] = await sql<TargetRow[]>`
        SELECT id, name, base_url, revision, data_class, suites, revoked_at FROM targets
         WHERE id = ${id} AND org_id = ${t.orgId}`;
      if (!row) throw new FedoraError("NOT_FOUND", "target not found");
      return targetView(row);
    },
  );
}

interface TargetRow {
  id: string;
  name: string;
  base_url: string;
  revision: string;
  data_class: string;
  suites: TargetSuite[];
  revoked_at: Date | null;
}

function targetView(row: TargetRow) {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    revision: row.revision,
    dataClass: row.data_class,
    production: false,
    suites: row.suites,
    revoked: row.revoked_at !== null,
  };
}
