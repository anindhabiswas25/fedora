import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app.ts";
import { requireTenant } from "../auth.ts";
import { decodeCursor, encodeCursor, errors, paginationQuery } from "../schemas.ts";

/** Read access to this organization's append-only audit trail (PRD §21, §23). */
export async function auditRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql } = ctx;
  app.get(
    "/audit/events",
    {
      schema: {
        tags: ["audit"],
        summary: "This organization's audit events, oldest first (policy denials carry a reason)",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { ...paginationQuery, decision: { enum: ["ALLOW", "DENY", "INFO"] } },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "audit:read");
      const q = req.query as { cursor?: string; limit: number; decision?: string };
      const after = decodeCursor(q.cursor) ?? "";
      const rows = await sql<
        {
          id: string;
          actor_id: string | null;
          action: string;
          decision: string;
          reason: string | null;
          subject: string | null;
          correlation_id: string;
          metadata: unknown;
          occurred_at: Date;
        }[]
      >`SELECT id, actor_id, action, decision, reason, subject, correlation_id, metadata, occurred_at
          FROM audit_events
         WHERE org_id = ${t.orgId} AND id > ${after} ${q.decision ? sql`AND decision = ${q.decision}` : sql``}
         ORDER BY id LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map((r) => ({
          id: r.id,
          actorId: r.actor_id,
          action: r.action,
          decision: r.decision,
          reason: r.reason,
          subject: r.subject,
          correlationId: r.correlation_id,
          metadata: r.metadata,
          occurredAt: r.occurred_at.toISOString(),
        })),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );
}
