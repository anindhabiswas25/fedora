import { audit, outbox } from "@fedora/api/audit";
import { Queue } from "bullmq";
import {
  EVALUATIONS_QUEUE,
  type Handler,
  MAX_ATTEMPTS,
  type QueueConfig,
  queueOpts,
} from "./events.ts";

/**
 * Event handlers of the orchestrator. Each runs inside the inbox transaction (see consumeOnce).
 *
 * dispatch     job.funding_confirmed → offer the job to its provider. Compare-and-set on row_version and
 *              status, so a stale or duplicated event can never dispatch a job whose canonical funding
 *              was lost in the meantime.
 * evaluation   job.evidence_confirmed → one evaluation work item per (job, evidence commitment).
 */
export function createHandlers(opts: { queue: QueueConfig }) {
  const evaluations = new Queue(EVALUATIONS_QUEUE, queueOpts(opts.queue));

  const dispatch: Handler = async (e, tx) => {
    const jobRowId = e.payload.jobRowId as string;
    const [job] = await tx<
      { status: string; dispatch: string; row_version: number; org_id: string; job_id: string }[]
    >`
      SELECT status, dispatch, row_version, org_id, job_id FROM jobs WHERE id = ${jobRowId}`;
    if (!job) return;
    if (job.status !== "FUNDED" || job.dispatch === "DISPATCHED") {
      await audit(tx, {
        orgId: job.org_id,
        actorId: null,
        action: "job.dispatch_skipped",
        decision: "INFO",
        reason: job.dispatch === "DISPATCHED" ? "ALREADY_DISPATCHED" : `STATUS_${job.status}`,
        subject: job.job_id,
        correlationId: e.correlationId,
      });
      return;
    }
    const updated = await tx`
      UPDATE jobs SET dispatch = 'DISPATCHED', row_version = row_version + 1, updated_at = now()
       WHERE id = ${jobRowId} AND row_version = ${job.row_version} AND status = 'FUNDED' RETURNING id`;
    if (updated.length === 0) throw new Error("job changed concurrently; retry");
    await outbox(tx, {
      orgId: job.org_id,
      type: "job.dispatched",
      payload: { jobId: job.job_id, jobRowId, channel: "provider-poll" },
      correlationId: e.correlationId,
    });
  };

  const evaluation: Handler = async (e) => {
    const jobRowId = e.payload.jobRowId as string;
    const evidenceHash = e.payload.evidenceHash as string;
    await evaluations.add(
      "evaluate",
      { jobRowId, jobId: e.jobId, evidenceHash, correlationId: e.correlationId },
      {
        jobId: `eval-${jobRowId}-${evidenceHash}`,
        attempts: MAX_ATTEMPTS,
        backoff: { type: "jitter" },
        removeOnFail: false,
      },
    );
  };

  return {
    handlers: {
      "job.funding_confirmed": [{ consumer: "orchestrator.dispatch", handle: dispatch }],
      "job.evidence_confirmed": [{ consumer: "orchestrator.evaluation", handle: evaluation }],
    } as Record<string, { consumer: string; handle: Handler }[]>,
    close: () => evaluations.close(),
  };
}
