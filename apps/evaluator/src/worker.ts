import type { ArtifactVault } from "@fedora/api/artifacts";
import { audit, outbox } from "@fedora/api/audit";
import type { Sql } from "@fedora/api/db";
import { jobAgreementAny } from "@fedora/api/jobs";
import { agentAccess } from "@fedora/category-ai-assessment/host";
import { targetProbe } from "@fedora/category-operations-monitor/host";
import { confinedBrowser } from "@fedora/category-software-browser/host";
import type { Sha256Label } from "@fedora/domain";
import { canonicalize, newId } from "@fedora/domain";
import { guardedGet } from "@fedora/netguard";
import {
  DLQ_QUEUE,
  deadLetter,
  EVALUATIONS_QUEUE,
  isFinalFailure,
  MAX_ATTEMPTS,
  type QueueConfig,
  queueOpts,
  workerSettings,
} from "@fedora/orchestrator";
import { evaluateWithProfile, type SealedInputs } from "@fedora/plugin-sdk";
import { runInSandbox } from "@fedora/sandbox";
import { annotate, count, observe, withSpan } from "@fedora/telemetry";
import { Queue, Worker } from "bullmq";
import type { Address, Hex, PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readSubmittedJob } from "./chain.ts";
import { dispatch } from "./dispatch.ts";
import { evaluateBounded, networkTarget } from "./evaluate.ts";
import { signVerdict, signVerdictV2 } from "./signer.ts";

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
  /**
   * ADR-011: run code-test-v1 on plain runc when gVisor is absent. Local tests and demos on synthetic code
   * only; never in production, where a missing gVisor makes code jobs abstain (SANDBOX_UNAVAILABLE).
   */
  sandboxAllowRunc?: boolean;
  budgetMs?: number;
  maxRuns?: number;
  retryDelaySeconds?: number;
  verdictTtlSeconds?: number;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

interface StoredEvaluation {
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE";
  reasonCode: string;
  /** v1: the outcome label; v2: the profile's outcome object as canonical JSON, or NOT_ASSESSED. */
  subjectOutcome: string;
  record: unknown;
  validUntil: number;
}

/**
 * The environment a profile's verifier runs in, built by the host from the job's own records (never from
 * the provider). api-replay-v1 gets its approved target; null means that target is gone (refused).
 */
async function environmentFor(
  sql: Sql,
  profileId: string,
  quoteId: string,
  allowPrivate: boolean,
  sandboxAllowRunc = false,
) {
  if (profileId === "browser-replay-v1" || profileId === "agent-benchmark-v1") {
    // The approved, unrevoked target of this job; reached only through the confined adapters.
    const [target] = await sql<{ base_url: string }[]>`
      SELECT t.base_url FROM quotes q JOIN targets t ON t.id = q.target_id AND t.org_id = q.org_id
       WHERE q.id = ${quoteId} AND t.revoked_at IS NULL`;
    if (!target) return null;
    return profileId === "browser-replay-v1"
      ? { browser: confinedBrowser({ baseUrl: target.base_url, allowPrivate }) }
      : { agent: agentAccess({ baseUrl: target.base_url, allowPrivate }) };
  }
  if (profileId === "monitor-check-v1") {
    // The approved, unrevoked target; GET only, agreed paths only (operations.monitor re-probe).
    const [target] = await sql<{ base_url: string }[]>`
      SELECT t.base_url FROM quotes q JOIN targets t ON t.id = q.target_id AND t.org_id = q.org_id
       WHERE q.id = ${quoteId} AND t.revoked_at IS NULL`;
    if (!target) return null;
    return { monitor: targetProbe(target.base_url, allowPrivate) };
  }
  if (profileId === "code-test-v1") {
    // The hardened sandbox (ADR-011): one throwaway container per test case; no credentials, no network.
    return {
      sandbox: {
        async run(files: Record<string, string>, command: string[]) {
          const r = await runInSandbox({
            files,
            command,
            allowRunc: sandboxAllowRunc,
            limits: { timeoutMs: 10_000 },
          });
          return {
            exitCode: r.exitCode,
            stdout: r.stdout,
            timedOut: r.timedOut,
            runtime: r.runtime,
          };
        },
      },
    };
  }
  if (profileId === "api-replay-v1") {
    const [target] = await sql<{ base_url: string }[]>`
      SELECT t.base_url FROM quotes q JOIN targets t ON t.id = q.target_id AND t.org_id = q.org_id
       WHERE q.id = ${quoteId} AND t.revoked_at IS NULL`;
    if (!target) return null;
    return {
      target: networkTarget({
        baseUrl: target.base_url,
        allowPrivate,
        probeRevision: probe(target.base_url, allowPrivate),
      }),
    };
  }
  // Every other reviewed profile recomputes from the committed agreement and evidence alone: it gets no
  // host resources (no network, no buyer records). A profile that needed some would fail and abstain.
  return {};
}

/**
 * Sealed evaluation inputs (ADR-011) for one job: only hashes listed in the agreement's `input.sealed`,
 * only from the buyer's organization. Anything else reads as absent.
 */
function sealedAccess(sql: Sql, orgId: string, input: unknown): SealedInputs {
  const raw = (input as { sealed?: unknown } | null)?.sealed;
  const allowed = new Set(
    Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [],
  );
  return {
    async get(sha256: string) {
      if (!allowed.has(sha256)) return null;
      const [r] = await sql<{ content: Buffer }[]>`
        SELECT content FROM sealed_inputs WHERE org_id = ${orgId} AND sha256 = ${sha256}`;
      return r ? new Uint8Array(r.content) : null;
    },
  };
}

export type EvaluateJobResult =
  | { outcome: "SIGNED"; decision: "ACCEPT" | "REJECT"; evaluationId: string }
  | {
      outcome: "REVIEW_OPENED";
      reviewId: string;
      proposal: "ACCEPT" | "REJECT" | "INCONCLUSIVE";
    }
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

  /** One evaluation, traced and timed (plan Step 16: correlation by job, evaluator and decision). */
  function evaluateJob(jobRowId: string): Promise<EvaluateJobResult> {
    const started = performance.now();
    return withSpan(
      "evaluator.evaluate",
      { "fedora.job_row_id": jobRowId, "fedora.evaluator": me },
      async () => {
        const r = await evaluateJobUntraced(jobRowId);
        const decision =
          r.outcome === "SIGNED"
            ? r.decision
            : r.outcome === "REVIEW_OPENED"
              ? `REVIEW_${r.proposal}`
              : r.outcome;
        annotate({
          "fedora.decision": decision,
          ...(r.outcome === "SKIPPED" ? { "fedora.reason": r.reason } : {}),
        });
        if (r.outcome !== "SKIPPED") {
          observe("fedora.evaluator.latency", (performance.now() - started) / 1000, {
            "fedora.decision": decision,
          });
          count("fedora.evaluations", { "fedora.decision": decision });
        }
        if (r.outcome === "INCONCLUSIVE") count("fedora.evidence.failures");
        return r;
      },
    );
  }

  async function evaluateJobUntraced(jobRowId: string): Promise<EvaluateJobResult> {
    const [job] = await sql<{ status: string; job_id: Hex; org_id: string; quote_id: string }[]>`
      SELECT status, job_id, org_id, quote_id FROM jobs WHERE id = ${jobRowId}`;
    if (!job) return { outcome: "SKIPPED", reason: "UNKNOWN_JOB" };
    annotate({ "fedora.job_id": job.job_id, "fedora.quote_id": job.quote_id });
    if (job.status !== "SUBMITTED") return { outcome: "SKIPPED", reason: `STATUS_${job.status}` };
    const agreement = await jobAgreementAny(sql, jobRowId);
    // ADR-012: under review terms the reviewer is the evaluator of record and this process only assists:
    // it runs the profile's checks and records an unsigned proposal for the reviewer.
    const review = agreement.schemaVersion === "2.0" ? agreement.review : undefined;
    if (!review && agreement.evaluator.toLowerCase() !== me.toLowerCase()) {
      return { outcome: "SKIPPED", reason: "NOT_ASSIGNED_EVALUATOR" };
    }
    // Evaluator dispatch by profile (ADR-010 §5): v1 agreements reach the unchanged v1 evaluator.
    const route = dispatch(agreement);
    if (route.kind === "refused") {
      await audit(sql, {
        orgId: job.org_id,
        actorId: null,
        action: "evaluation.refused",
        decision: "DENY",
        reason: route.code,
        subject: job.job_id,
        correlationId: `eval:${jobRowId}`,
        metadata: { detail: route.detail },
      });
      return { outcome: "SKIPPED", reason: route.code };
    }
    const read = await readSubmittedJob(
      client,
      opts.escrow,
      agreement,
      review ? agreement.evaluator : me,
    );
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
    if (review) {
      const [open] = await sql`SELECT 1 FROM reviews WHERE job_row_id = ${jobRowId}
                                 AND evidence_hash = ${read.job.evidenceHash.toLowerCase()}`;
      if (open) return { outcome: "SKIPPED", reason: "REVIEW_ALREADY_OPEN" };
    }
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
    const allowPrivate = opts.allowPrivateTargets ?? false;
    const ttl = opts.verdictTtlSeconds ?? 300;
    const budgetMs = opts.budgetMs ?? 60_000;
    const manifest = delivery ? JSON.parse(delivery.manifest_jcs) : null;
    let r: StoredEvaluation;
    let signed: { reasonHash: Hex; signature: Hex } | null;
    if (route.kind === "v1" && agreement.schemaVersion === "1.0") {
      // v1: the unchanged api-replay-v1 evaluator and signer (G-01).
      const [target] = await sql<{ base_url: string }[]>`
        SELECT t.base_url FROM quotes q JOIN targets t ON t.id = q.target_id AND t.org_id = q.org_id
         WHERE q.id = ${job.quote_id}`;
      const evaluation = await evaluateBounded(
        {
          agreement,
          onChain: read.job,
          manifest,
          files,
          target: networkTarget({
            baseUrl: target!.base_url,
            allowPrivate,
            probeRevision: probe(target!.base_url, allowPrivate),
          }),
          now: chainNow,
          verdictTtlSeconds: ttl,
        },
        budgetMs,
      );
      const v = evaluation.record;
      signed =
        v.decision === "INCONCLUSIVE"
          ? null
          : await signVerdict({
              record: v,
              chainId: opts.chainId,
              escrow: opts.escrow,
              privateKey: opts.privateKey,
            });
      r = {
        decision: v.decision,
        reasonCode: v.reasonCode,
        subjectOutcome: v.subjectOutcome,
        record: v,
        validUntil: v.validUntil,
      };
    } else if (route.kind === "v2" && agreement.schemaVersion === "2.0") {
      // v2: the exact reviewed plugin, in a host-built environment; the host signs after its own checks.
      const environment = await environmentFor(
        sql,
        agreement.profile.id,
        job.quote_id,
        allowPrivate,
        opts.sandboxAllowRunc ?? false,
      );
      if (!environment) {
        await audit(sql, {
          orgId: job.org_id,
          actorId: null,
          action: "evaluation.refused",
          decision: "DENY",
          reason: "EVALUATOR_UNAVAILABLE",
          subject: job.job_id,
          correlationId: `eval:${jobRowId}`,
          metadata: { detail: `no evaluation environment for ${agreement.profile.id}` },
        });
        return { outcome: "SKIPPED", reason: "EVALUATOR_UNAVAILABLE" };
      }
      const { record: v } = await evaluateWithProfile(route.plugin, {
        agreement,
        onChain: read.job,
        manifest,
        files,
        // Every v2 profile may read the sealed inputs its own agreement lists, for this buyer only.
        environment: {
          ...environment,
          sealed: sealedAccess(sql, job.org_id, agreement.input),
        } as never,
        now: chainNow,
        verdictTtlSeconds: ttl,
        budgetMs,
      });
      if (review) {
        // The proposal is stored, never signed: only the reviewer's own signature settles (ADR-012).
        const reviewId = newId("rev");
        await sql.begin(async (tx) => {
          await tx`INSERT INTO reviews (id, job_row_id, org_id, reviewer, evidence_hash, proposal,
                                        proposal_decision, proposal_reason)
                   VALUES (${reviewId}, ${jobRowId}, ${job.org_id}, ${review.reviewer.toLowerCase()},
                           ${read.job.evidenceHash.toLowerCase()}, ${tx.json(v as never)},
                           ${v.deliveryDecision}, ${v.reasonCode})`;
          await outbox(tx, {
            orgId: job.org_id,
            type: "review.required",
            payload: {
              jobId: job.job_id,
              jobRowId,
              reviewId,
              reviewer: review.reviewer.toLowerCase(),
              proposal: v.deliveryDecision,
              reasonCode: v.reasonCode,
              reviewDeadline: agreement.reviewDeadline,
            },
            correlationId: `eval:${jobRowId}`,
          });
        });
        log("review opened", {
          jobId: job.job_id,
          proposal: v.deliveryDecision,
          reason: v.reasonCode,
        });
        return { outcome: "REVIEW_OPENED", reviewId, proposal: v.deliveryDecision };
      }
      signed =
        v.deliveryDecision === "INCONCLUSIVE"
          ? null
          : await signVerdictV2({
              record: v,
              agreement,
              onChainEvidenceHash: read.job.evidenceHash,
              now: chainNow,
              chainId: opts.chainId,
              escrow: opts.escrow,
              privateKey: opts.privateKey,
            });
      r = {
        decision: v.deliveryDecision,
        reasonCode: v.reasonCode,
        subjectOutcome: v.subjectOutcome ? canonicalize(v.subjectOutcome) : "NOT_ASSESSED",
        record: v,
        validUntil: v.validUntil,
      };
    } else {
      throw new Error("dispatch and agreement version disagree");
    }

    const id = newId("eval");
    await sql.begin(async (tx) => {
      await tx`INSERT INTO evaluations (id, job_row_id, evaluator, evidence_hash, run_no, decision, reason_code,
                                        subject_outcome, record, reason_hash, signature, valid_until)
               VALUES (${id}, ${jobRowId}, ${me.toLowerCase()}, ${read.job.evidenceHash.toLowerCase()}, ${runs + 1},
                       ${r.decision}, ${r.reasonCode}, ${r.subjectOutcome}, ${tx.json(r.record as never)},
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
      if (job && isFinalFailure(job, err)) {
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
