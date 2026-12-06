import { FedoraError, newId, sha256Label } from "@fedora/domain";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app.ts";
import { audit } from "../audit.ts";
import { requireTenant } from "../auth.ts";
import type { Db } from "../db.ts";
import { errorsV2 } from "../schemas.ts";

/**
 * Sealed evaluation inputs (ADR-011): content a buyer gives only to the evaluator, such as hidden
 * acceptance tests or hidden assessment tasks. An agreement references them by sha256 in `input.sealed`;
 * the provider sees the hashes, never the content. Immutable once stored.
 */
const SHA = "^sha256:[0-9a-f]{64}$";

/** The sealed hashes an agreement input references (profiles put them in `input.sealed`). */
export function sealedRefs(input: unknown): string[] {
  const s = (input as { sealed?: unknown } | null)?.sealed;
  return Array.isArray(s) ? s.filter((x): x is string => typeof x === "string") : [];
}

/** Hashes in `refs` the organization has not stored (empty: all present). */
export async function missingSealed(db: Db, orgId: string, refs: string[]): Promise<string[]> {
  if (refs.length === 0) return [];
  const rows = await db<{ sha256: string }[]>`
    SELECT sha256 FROM sealed_inputs WHERE org_id = ${orgId} AND sha256 = ANY(${refs})`;
  const have = new Set(rows.map((r) => r.sha256));
  return refs.filter((r) => !have.has(r));
}

export async function sealedRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql } = ctx;

  app.post(
    "/sealed-inputs",
    {
      schema: {
        tags: ["procurement-v2"],
        summary: "Store a sealed evaluation input (hidden tests or tasks); returns its sha256",
        description:
          "Only the evaluator of a job whose agreement lists this sha256 in input.sealed, for this organization, " +
          "ever reads the content. The provider sees the hash only. Immutable; storing the same content twice " +
          "returns the same record.",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["content", "mediaType"],
          properties: {
            content: { type: "string", minLength: 1, maxLength: 262144 },
            mediaType: { enum: ["application/json", "text/plain"] },
          },
        },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "quotes:create", "customer");
      const { content, mediaType } = req.body as {
        content: string;
        mediaType: "application/json" | "text/plain";
      };
      const bytes = Buffer.from(content, "utf8");
      if (bytes.length > 262144)
        throw new FedoraError("VALIDATION_FAILED", "sealed input is larger than 256 KiB");
      if (mediaType === "application/json") {
        try {
          JSON.parse(content);
        } catch {
          throw new FedoraError("VALIDATION_FAILED", "content is not JSON");
        }
      }
      const sha256 = sha256Label(bytes);
      const id = newId("sin");
      await sql`INSERT INTO sealed_inputs (id, org_id, sha256, media_type, bytes, content, created_by)
                VALUES (${id}, ${t.orgId}, ${sha256}, ${mediaType}, ${bytes.length}, ${bytes}, ${t.principalId})
                ON CONFLICT (org_id, sha256) DO NOTHING`;
      const [row] = await sql<{ id: string; created_at: Date }[]>`
        SELECT id, created_at FROM sealed_inputs WHERE org_id = ${t.orgId} AND sha256 = ${sha256}`;
      await audit(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "sealed_input.store",
        decision: "ALLOW",
        subject: row!.id,
        correlationId: req.id,
        metadata: { sha256, bytes: bytes.length },
      });
      return reply.code(201).send({
        id: row!.id,
        sha256,
        mediaType,
        bytes: bytes.length,
        createdAt: row!.created_at.toISOString(),
      });
    },
  );

  app.get(
    "/sealed-inputs/:sha256",
    {
      schema: {
        tags: ["procurement-v2"],
        summary: "Metadata of one of this organization's sealed inputs (never the content)",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["sha256"],
          properties: { sha256: { type: "string", pattern: SHA } },
        },
        response: errorsV2(401, 403, 404),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const { sha256 } = req.params as { sha256: string };
      const [r] = await sql<{ id: string; media_type: string; bytes: number; created_at: Date }[]>`
        SELECT id, media_type, bytes, created_at FROM sealed_inputs WHERE org_id = ${t.orgId} AND sha256 = ${sha256}`;
      if (!r) throw new FedoraError("NOT_FOUND", "sealed input not found");
      return {
        id: r.id,
        sha256,
        mediaType: r.media_type,
        bytes: r.bytes,
        createdAt: r.created_at.toISOString(),
      };
    },
  );
}
