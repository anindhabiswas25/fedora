import { audit, outbox } from "@fedora/api/audit";
import type { Sql, Tx } from "@fedora/api/db";
import { validate } from "@fedora/schemas";
import { observe, withSpan } from "@fedora/telemetry";
import { type ConnectionOptions, type Job, Queue, Worker } from "bullmq";

/**
 * Transactional outbox → BullMQ (PRD §23).
 *
 *   dispatcher  leases unpublished outbox rows (SKIP LOCKED + lease expiry, so two dispatchers never hold
 *               the same row), publishes each with the eventId as the BullMQ job id, then marks it
 *               published. A crash between publish and mark re-publishes: delivery is at-least-once.
 *   consumers   each handler runs at most once per (consumer, eventId) thanks to the inbox table; the
 *               inbox row commits in the same transaction as the handler's own writes.
 *   failures    bounded exponential backoff with full jitter; after the last attempt the event is
 *               dead-lettered (table + DLQ queue) for operator replay with a stated reason.
 */
export const EVENTS_QUEUE = "fedora-events";
export const EVALUATIONS_QUEUE = "fedora-evaluations";
export const DLQ_QUEUE = "fedora-dlq";

export const MAX_ATTEMPTS = 8;

/** Full-jitter exponential backoff: uniform in [0, min(cap, base·2^(attempt-1))]. */
export function backoffDelay(
  attemptsMade: number,
  random = Math.random,
  baseMs = 500,
  capMs = 60_000,
) {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attemptsMade - 1));
  return Math.floor(random() * ceiling);
}

export interface EventEnvelope {
  eventId: string;
  type: string;
  schemaVersion: "1.0";
  jobId?: string;
  attemptId?: string;
  sequence: number;
  occurredAt: string;
  correlationId: string;
  payload: Record<string, unknown>;
}

interface OutboxRow {
  event_id: string;
  type: string;
  payload: Record<string, unknown>;
  correlation_id: string;
  occurred_at: Date;
  sequence: string;
}

export function envelope(row: OutboxRow): EventEnvelope {
  const p = row.payload;
  const env: EventEnvelope = {
    eventId: row.event_id,
    type: row.type,
    schemaVersion: "1.0",
    ...(typeof p.jobId === "string" ? { jobId: p.jobId } : {}),
    ...(typeof p.attemptId === "string" ? { attemptId: p.attemptId } : {}),
    sequence: Number(row.sequence),
    occurredAt: row.occurred_at.toISOString(),
    correlationId: row.correlation_id.slice(0, 128),
    payload: p,
  };
  return env;
}

/** Public event types must match the frozen envelope schema; internal work items are not published. */
export function isPublicEnvelopeValid(e: EventEnvelope): boolean {
  return validate("event", e).ok;
}

/** Redis connection plus an optional key prefix (isolates test runs and environments). */
export interface QueueConfig {
  connection: ConnectionOptions;
  prefix?: string;
}

export const queueOpts = (q: QueueConfig) => ({
  connection: q.connection,
  ...(q.prefix ? { prefix: q.prefix } : {}),
});

export function createDispatcher(opts: {
  sql: Sql;
  queue: QueueConfig;
  /** How long a publish batch is leased; a dispatcher that dies mid-batch is replaced after this. */
  leaseSeconds?: number;
  batch?: number;
}) {
  const queue = new Queue(EVENTS_QUEUE, queueOpts(opts.queue));
  const lease = opts.leaseSeconds ?? 30;

  /** Publishes one batch; returns how many events were published. */
  async function publishOnce(): Promise<number> {
    const rows = await opts.sql<OutboxRow[]>`
      UPDATE outbox SET leased_until = now() + make_interval(secs => ${lease}), attempts = attempts + 1
       WHERE event_id IN (
         SELECT event_id FROM outbox
          WHERE published_at IS NULL AND (leased_until IS NULL OR leased_until < now())
          ORDER BY sequence LIMIT ${opts.batch ?? 100} FOR UPDATE SKIP LOCKED)
      RETURNING event_id, type, payload, correlation_id, occurred_at, sequence::text`;
    if (rows.length === 0) return 0;
    rows.sort((a, b) => Number(a.sequence) - Number(b.sequence));
    for (const row of rows) {
      await queue.add(row.type, envelope(row), {
        jobId: row.event_id,
        attempts: MAX_ATTEMPTS,
        backoff: { type: "jitter" },
        removeOnComplete: { age: 86_400, count: 10_000 },
        removeOnFail: false,
      });
      await opts.sql`UPDATE outbox SET published_at = now(), leased_until = NULL WHERE event_id = ${row.event_id}`;
    }
    return rows.length;
  }

  return { publishOnce, queue, close: () => queue.close() };
}

export type Handler = (e: EventEnvelope, tx: Tx) => Promise<void>;

/**
 * Runs `handler` for an event exactly once per consumer: the inbox insert and the handler's writes share
 * one transaction, so a duplicate delivery (re-publish, retry after a crash, operator replay of an event
 * that did complete) is a no-op.
 */
export async function consumeOnce(sql: Sql, consumer: string, e: EventEnvelope, handler: Handler) {
  const p = e.payload;
  const attrs = {
    "fedora.event_type": e.type,
    "fedora.correlation_id": e.correlationId,
    "fedora.job_id": e.jobId ?? null,
    "fedora.job_row_id": typeof p.jobRowId === "string" ? p.jobRowId : null,
    "fedora.quote_id": typeof p.quoteId === "string" ? p.quoteId : null,
    "fedora.execution_id": e.attemptId ?? null,
    "fedora.tx_hash": typeof p.txHash === "string" ? p.txHash : null,
  };
  observe("fedora.queue.lag", (Date.now() - Date.parse(e.occurredAt)) / 1000, {
    "fedora.event_type": e.type,
  });
  return withSpan(`consume ${e.type}`, attrs, () => consumeUntraced(sql, consumer, e, handler));
}

async function consumeUntraced(sql: Sql, consumer: string, e: EventEnvelope, handler: Handler) {
  return sql.begin(async (tx) => {
    const fresh = await tx`INSERT INTO inbox (consumer, event_id) VALUES (${consumer}, ${e.eventId})
                           ON CONFLICT DO NOTHING RETURNING event_id`;
    if (fresh.length === 0) return false;
    await handler(e, tx);
    return true;
  });
}

/** Records an event that exhausted its attempts, for operator replay. */
export async function deadLetter(
  sql: Sql,
  dlq: Queue,
  queueName: string,
  job: Job,
  error: string,
): Promise<void> {
  const e = job.data as EventEnvelope;
  await sql`INSERT INTO dead_letters (queue, event_id, type, payload, error, attempts)
            VALUES (${queueName}, ${e.eventId ?? String(job.id)}, ${e.type ?? job.name}, ${sql.json(job.data)},
                    ${error.slice(0, 2000)}, ${job.attemptsMade})`;
  await dlq.add(job.name, job.data, { jobId: `dlq-${queueName}-${job.id}` });
  await audit(sql, {
    orgId: null,
    actorId: null,
    action: "queue.dead_lettered",
    decision: "INFO",
    reason: "MAX_ATTEMPTS",
    subject: String(job.id),
    correlationId: e.correlationId ?? String(job.id),
    metadata: { queue: queueName, type: e.type ?? job.name },
  });
}

/**
 * Operator replay (PRD §23): re-enqueues a dead-lettered event under a new BullMQ id. The reason and the
 * operator are recorded. Consumers still dedupe by eventId, so replaying an event whose handler did
 * commit is harmless.
 */
export async function replayDeadLetter(
  sql: Sql,
  queueConfig: QueueConfig,
  id: number,
  reason: string,
  operator: string,
): Promise<void> {
  if (reason.trim().length < 5) throw new Error("a replay needs a reason");
  const [row] = await sql<
    { queue: string; type: string; payload: EventEnvelope; replayed_at: Date | null }[]
  >`
    SELECT queue, type, payload, replayed_at FROM dead_letters WHERE id = ${id}`;
  if (!row) throw new Error(`dead letter ${id} not found`);
  const q = new Queue(row.queue, queueOpts(queueConfig));
  try {
    await q.add(row.type, row.payload, {
      jobId: `replay-${id}-${Date.now()}`,
      attempts: MAX_ATTEMPTS,
      backoff: { type: "jitter" },
      removeOnFail: false,
    });
  } finally {
    await q.close();
  }
  await sql`UPDATE dead_letters SET replayed_at = now(), replay_reason = ${reason}, replayed_by = ${operator}
             WHERE id = ${id}`;
  await audit(sql, {
    orgId: null,
    actorId: operator,
    action: "queue.replayed",
    decision: "INFO",
    reason,
    subject: String(id),
    correlationId: `replay-${id}`,
  });
}

/**
 * Worker options shared by every consumer: jittered backoff, and crash recovery (T-OP01). A worker that
 * dies mid-job holds its lock until `QUEUE_LOCK_MS` (default 30 s) passes; another worker then takes the
 * job back. Handlers are idempotent (inbox dedupe, chain re-reads), so running a job again is safe, and a
 * job may stall several times before it is given up and dead-lettered.
 */
export const MAX_STALLS = 10;
export function workerSettings(env: Record<string, string | undefined> = process.env) {
  const lockMs = Number(env.QUEUE_LOCK_MS ?? 30_000);
  if (!Number.isInteger(lockMs) || lockMs < 1_000) throw new Error("QUEUE_LOCK_MS must be >= 1000");
  return {
    lockDuration: lockMs,
    stalledInterval: lockMs,
    maxStalledCount: MAX_STALLS,
    settings: {
      backoffStrategy: (attemptsMade: number) => backoffDelay(attemptsMade),
    },
  };
}

/** True when BullMQ will not run this job again: retries exhausted, or stalled too often. */
export function isFinalFailure(
  job: { attemptsMade: number; opts: { attempts?: number } },
  err: Error,
) {
  return (
    job.attemptsMade >= (job.opts.attempts ?? 1) ||
    /stalled more than allowable limit/i.test(err.message)
  );
}

export function createEventConsumer(opts: {
  sql: Sql;
  queue: QueueConfig;
  handlers: Record<string, { consumer: string; handle: Handler }[]>;
  concurrency?: number;
}) {
  const dlq = new Queue(DLQ_QUEUE, queueOpts(opts.queue));
  const worker = new Worker(
    EVENTS_QUEUE,
    async (job) => {
      const e = job.data as EventEnvelope;
      for (const h of opts.handlers[e.type] ?? []) {
        await consumeOnce(opts.sql, h.consumer, e, h.handle);
      }
    },
    { ...queueOpts(opts.queue), concurrency: opts.concurrency ?? 4, ...workerSettings() },
  );
  worker.on("failed", async (job, err) => {
    if (job && isFinalFailure(job, err)) {
      await deadLetter(opts.sql, dlq, EVENTS_QUEUE, job, err.message).catch(() => {});
    }
  });
  return {
    worker,
    async close() {
      await worker.close();
      await dlq.close();
    },
  };
}

export { outbox };
