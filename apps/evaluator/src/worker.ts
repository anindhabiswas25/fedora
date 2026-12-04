import type { ArtifactVault } from "@fedora/api/artifacts";
import { audit, outbox } from "@fedora/api/audit";
import type { Sql } from "@fedora/api/db";
import { jobAgreement } from "@fedora/api/jobs";
import type { Sha256Label } from "@fedora/domain";
import { newId } from "@fedora/domain";
import { guardedGet } from "@fedora/netguard";
import {
  DLQ_QUEUE,
  deadLetter,
  EVALUATIONS_QUEUE,
  MAX_ATTEMPTS,
  type QueueConfig,
  queueOpts,
  workerSettings,
} from "@fedora/orchestrator";
import { Queue, Worker } from "bullmq";
import type { Address, Hex, PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readSubmittedJob } from "./chain.ts";
import { evaluateBounded, networkTarget } from "./evaluate.ts";
import { signVerdict } from "./signer.ts";

/**
 * Evaluator process for live jobs (PRD §18, Step 5). Trusted inputs come from JobEscrow; the evidence comes
 * from the private artifact store and is checked against the on-chain commitment; the suite is replayed
 * independently against the approved target. Every run is recorded immutably. Only ACCEPT and REJECT are
 * signed, with the evaluator's own key, which never leaves this process. INCONCLUSIVE is retried a
 * bounded number of times before the review deadline; if it never resolves, the keeper's expiry refunds
 * the vault. The evaluator never sends transactions: any relayer (the keeper) submits the signed verdict.
 */
export interface EvaluatorWorkerOptions {
  sql: Sql;
  client: PublicClient;
  artifacts: ArtifactVault;
  escrow: Address;
  chainId: number;
  privateKey: Hex;
  /** Fixture or customer-hosted targets only; never on public targets. */
  allowPrivateTargets?: boolean;
  budgetMs?: number;
  maxRuns?: number;
  retryDelaySeconds?: number;
  verdictTtlSeconds?: number;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

export type EvaluateJobResult =
  | { outcome: "SIGNED"; decision: "ACCEPT" | "REJECT"; evaluationId: string }
  | { outcome: "INCONCLUSIVE"; evaluationId: string; retryInSeconds: number | null }
  | { outcome: "SKIPPED"; reason: string };

function probe(baseUrl: string, allowPrivate: boolean) {
  return async (): Promise<Sha256Label | null | "UNREACHABLE"> => {
    const r = await guardedGet(new URL("/__fixture/revision", baseUrl).toString(), {
      timeoutMs: 2_000,
      maxBytes: 4_096,
      ...(allowPrivate ? { allowPrivate: true } : {}),
    });
    if (!r.ok) return "UNREACHABLE";
    if (r.status !== 200) return null;
    try {
      const rev = (JSON.parse(r.body.toString("utf8")) as { revision?: unknown }).revision;
      return typeof rev === "string" && /^sha256:[0-9a-f]{64}$/.test(rev)
        ? (rev as Sha256Label)
        : null;
    } catch {
      return null;
    }
  };
}

export function createEvaluatorWorker(opts: EvaluatorWorkerOptions) {
  const { sql, client } = opts;
  const me = privateKeyToAccount(opts.privateKey).address;
  const maxRuns = opts.maxRuns ?? 3;
  const retryDelay = opts.retryDelaySeconds ?? 30;
  const log = opts.log ?? (() => {});

  async function evaluateJob(jobRowId: string): Promise<EvaluateJobResult> {
    const [job] = await sql<{ status: string; job_id: Hex; org_id: string; quote_id: string }[]>`
      SELECT status, job_id, org_id, quote_id FROM jobs WHERE id = ${jobRowId}`;
    if (!job) return { outcome: "SKIPPED", reason: "UNKNOWN_JOB" };
    if (job.status !== "SUBMITTED") return { outcome: "SKIPPED", reason: `STATUS_${job.status}` };
    const agreement = await jobAgreement(sql, jobRowId);
    if (agreement.evaluator.toLowerCase() !== me.toLowerCase()) {
      return { outcome: "SKIPPED", reason: "NOT_ASSIGNED_EVALUATOR" };
    }
    const read = await readSubmittedJob(client, opts.escrow, agreement, me);
    if (!read.ok) {
      if (read.reason === "NOT_SUBMITTED" && read.status !== "FUNDED")
        return { outcome: "SKIPPED", reason: `ONCHAIN_${read.status}` };
      if (read.reason !== "NOT_SUBMITTED") {
        await audit(sql, {
          orgId: job.org_id,
          actorId: null,
          action: "evaluation.refused",
          decision: "DENY",
          reason: read.reason,
          subject: job.job_id,
          correlationId: `eval:${jobRowId}`,
        });
        return { outcome: "SKIPPED", reason: read.reason };
      }
      throw new Error("job not yet SUBMITTED on chain; retry");
    }
    const chainNow = Number((await client.getBlock()).timestamp);
    const [prior] = await sql<{ runs: number; signed_valid: number }[]>`
      SELECT count(*)::int AS runs,
             count(*) FILTER (WHERE decision <> 'INCONCLUSIVE' AND evidence_hash = ${read.job.evidenceHash}
                                AND valid_until > ${chainNow})::int AS signed_valid
        FROM evaluations WHERE job_row_id = ${jobRowId}`;
    if ((prior?.signed_valid ?? 0) > 0) return { outcome: "SKIPPED", reason: "ALREADY_SIGNED" };
    const runs = prior?.runs ?? 0;
    if (runs >= maxRuns) return { outcome: "SKIPPED", reason: "RUN_BOUND_REACHED" };

    // Evidence: the delivery whose manifest hashes to the on-chain commitment, read from the private store.
    const [delivery] = await sql<{ id: string; manifest_jcs: string; attempt_id: string }[]>`
      SELECT id, manifest_jcs, attempt_id FROM executions
       WHERE job_row_id = ${jobRowId} AND status = 'DELIVERED' AND evidence_hash = ${read.job.evidenceHash}`;
    const files: Record<string, Uint8Array> = {};
    if (delivery) {
      const rows = await sql<{ name: string; storage_key: string }[]>`
        SELECT name, storage_key FROM artifacts WHERE execution_id = ${delivery.id} AND status = 'VERIFIED'
           AND deleted_at IS NULL`;
      for (const r of rows) {
        const bytes = await opts.artifacts.get(job.job_id, r.storage_key);
        if (bytes) files[r.name] = bytes;
      }
      await audit(sql, {
        orgId: job.org_id,
        actorId: null,
        action: "artifact.read_by_evaluator",
        decision: "ALLOW",
        subject: job.job_id,
        correlationId: `eval:${jobRowId}`,
        metadata: { attemptId: delivery.attempt_id, files: Object.keys(files) },
      });
    }
    const [target] = await sql<{ base_url: string }[]>`
      SELECT t.base_url FROM quotes q JOIN targets t ON t.id = q.target_id AND t.org_id = q.org_id
       WHERE q.id = ${job.quote_id}`;
    const allowPrivate = opts.allowPrivateTargets ?? false;
    const evaluation = await evaluateBounded(
      {
        agreement,
        onChain: read.job,
        manifest: delivery ? JSON.parse(delivery.manifest_jcs) : null,
        files,
        target: networkTarget({
          baseUrl: target!.base_url,
          allowPrivate,
          probeRevision: probe(target!.base_url, allowPrivate),
        }),
        now: chainNow,
        verdictTtlSeconds: opts.verdictTtlSeconds ?? 300,
      },
      opts.budgetMs ?? 60_000,
    );

    const r = evaluation.record;
    const signed =
      r.decision === "INCONCLUSIVE"
        ? null
        : await signVerdict({
            record: r,
            chainId: opts.chainId,
            escrow: opts.escrow,
            privateKey: opts.privateKey,
          });
    const id = newId("eval");
    await sql.begin(async (tx) => {
      await tx`INSERT INTO evaluations (id, job_row_id, evaluator, evidence_hash, run_no, decision, reason_code,
                                        subject_outcome, record, reason_hash, signature, valid_until)
               VALUES (${id}, ${jobRowId}, ${me.toLowerCase()}, ${read.job.evidenceHash.toLowerCase()}, ${runs + 1},
                       ${r.decision}, ${r.reasonCode}, ${r.subjectOutcome}, ${tx.json(r as never)},
                       ${signed?.reasonHash ?? null}, ${signed?.signature ?? null},
                       ${signed ? r.validUntil : null})`;
      await outbox(tx, {
        orgId: job.org_id,
        type: "job.evaluation_recorded",
        payload: {
          jobId: job.job_id,
          jobRowId,
          evaluationId: id,
          runNo: runs + 1,
          decision: r.decision,
          reasonCode: r.reasonCode,
          subjectOutcome: r.subjectOutcome,
        },
        correlationId: `eval:${jobRowId}`,
      });
    });
    log("evaluation recorded", {
      jobId: job.job_id,
      decision: r.decision,
      reason: r.reasonCode,
      run: runs + 1,
    });
    if (r.decision === "INCONCLUSIVE") {
      const canRetry = runs + 1 < maxRuns && chainNow + retryDelay < agreement.reviewDeadline;
      return {
        outcome: "INCONCLUSIVE",
        evaluationId: id,
        retryInSeconds: canRetry ? retryDelay : null,
      };
    }
    return { outcome: "SIGNED", decision: r.decision, evaluationId: id };
  }

  /** Consumes the evaluation queue; INCONCLUSIVE runs are re-queued after a delay within the run bound. */
  function start(qc: QueueConfig) {
    const queue = new Queue(EVALUATIONS_QUEUE, queueOpts(qc));
    const dlq = new Queue(DLQ_QUEUE, queueOpts(qc));
    const worker = new Worker(
      EVALUATIONS_QUEUE,
      async (job) => {
        const res = await evaluateJob(job.data.jobRowId as string);
        if (res.outcome === "INCONCLUSIVE" && res.retryInSeconds !== null) {
          await queue.add("evaluate", job.data, {
            jobId: `${job.id}-retry-${res.evaluationId}`,
            delay: res.retryInSeconds * 1000,
            attempts: MAX_ATTEMPTS,
            backoff: { type: "jitter" },
            removeOnFail: false,
          });
        }
        return res;
      },
      { ...queueOpts(qc), concurrency: 1, ...workerSettings() },
    );
    worker.on("failed", async (job, err) => {
      if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
        await deadLetter(sql, dlq, EVALUATIONS_QUEUE, job, err.message).catch(() => {});
      }
    });
    return {
      worker,
      async close() {
        await worker.close();
        await queue.close();
        await dlq.close();
      },
    };
  }

  return { evaluateJob, start, address: me };
}
