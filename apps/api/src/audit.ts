import { createHash } from "node:crypto";
import { canonicalize, newId } from "@fedora/domain";
import type { EventType } from "@fedora/schemas";
import { count } from "@fedora/telemetry";
import type { Db, Sql } from "./db.ts";

/**
 * Append-only audit trail and transactional outbox (PRD §23). Callers pass the same transaction they
 * use for the state change, so the record and the change commit together. Metadata must already be
 * redacted: never pass tokens, secrets or raw provider errors.
 */
export interface AuditEntry {
  orgId: string | null;
  actorId: string | null;
  action: string;
  decision: "ALLOW" | "DENY" | "INFO";
  reason?: string;
  subject?: string;
  correlationId: string;
  metadata?: Record<string, unknown>;
}

export async function audit(db: Db, e: AuditEntry): Promise<string> {
  const id = newId("evt");
  await db`INSERT INTO audit_events (id, org_id, actor_id, action, decision, reason, subject, correlation_id, metadata)
           VALUES (${id}, ${e.orgId}, ${e.actorId}, ${e.action}, ${e.decision}, ${e.reason ?? null},
                   ${e.subject ?? null}, ${e.correlationId}, ${db.json((e.metadata ?? {}) as never)})`;
  return id;
}

/** Outbox event types: the PRD §22 public events plus internal work items. */
export type OutboxType =
  | EventType
  | "qualification.requested"
  /** v2 event (urn:fedora:schema:event:2): a reviewed job awaits its human reviewer (ADR-012). */
  | "review.required"
  /** Canonical funding disappeared (reorg): dispatch stopped. Internal; not a public event type. */
  | "job.funding_reverted";

export async function outbox(
  db: Db,
  e: {
    orgId: string | null;
    type: OutboxType;
    payload: Record<string, unknown>;
    correlationId: string;
  },
): Promise<string> {
  const eventId = newId("evt");
  const payloadHash = createHash("sha256").update(canonicalize(e.payload)).digest("hex");
  await db`INSERT INTO outbox (event_id, org_id, type, payload, payload_hash, correlation_id)
           VALUES (${eventId}, ${e.orgId}, ${e.type}, ${db.json(e.payload as never)}, ${payloadHash}, ${e.correlationId})`;
  return eventId;
}

/**
 * Records a policy denial (PRD §09: every denial logs a reason) as an audit row plus a `policy.denied`
 * event. Written in its own transaction because the request that triggered it is about to fail.
 */
export async function recordDenial(
  sql: Sql,
  e: Omit<AuditEntry, "decision"> & { reason: string },
): Promise<void> {
  count("fedora.policy.denials", { "fedora.reason": e.reason });
  await sql.begin(async (tx) => {
    await audit(tx, { ...e, decision: "DENY" });
    await outbox(tx, {
      orgId: e.orgId,
      type: "policy.denied",
      payload: { action: e.action, reason: e.reason, subject: e.subject ?? null },
      correlationId: e.correlationId,
    });
  });
}
