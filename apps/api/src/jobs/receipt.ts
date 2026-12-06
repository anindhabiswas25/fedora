import { formatTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import { explorerTxUrl } from "@fedora/qday";
import type { AnyAgreement } from "@fedora/schemas";
import type { Db } from "../db.ts";
import type { JobRow } from "./store.ts";

/**
 * Commercial receipt (PRD §17, §22). A record of what was agreed, committed, decided and paid, with the
 * chain references to check it. It is deliberately NOT a security certificate: the delivery verdict says
 * whether the contracted inspection was delivered; the subject outcome says what that inspection found.
 * Chain block times and provider-claimed times are labelled separately.
 */
export const RECEIPT_LIMITATIONS = [
  "This receipt records a commercial transaction. It is not a security certification of the application under test.",
  "ACCEPT means the contracted inspection was delivered and independently reproduced, not that the application passed.",
  "The P0 evaluator is operated by Fedora; worker and evaluator independence is a disclosed trust assumption.",
  "Execution times in the evidence are claimed by the provider; only chain block times are independently observed.",
  "Testnet tokens have no monetary value.",
];

const iso = (unix: string | number | null) =>
  unix === null ? null : new Date(Number(unix) * 1000).toISOString();

export async function buildReceipt(
  db: Db,
  job: JobRow,
  opts: { chainExplorer: boolean; escrow: string },
) {
  const [q] = await db<
    { agreement: AnyAgreement }[]
  >`SELECT agreement FROM quotes WHERE id = ${job.quote_id}`;
  const a = (q as { agreement: AnyAgreement }).agreement;
  const link = (tx: string | null) =>
    tx && opts.chainExplorer ? explorerTxUrl(tx as `0x${string}`) : null;
  const amount = (base: bigint) => ({
    baseUnits: base.toString(),
    display: formatTokenAmount(base, TUSD8_DECIMALS),
  });

  const claims = await db<
    {
      beneficiary: string;
      credited: string;
      paid: string;
      credit_tx: string | null;
      paid_tx: string | null;
    }[]
  >`SELECT beneficiary, credited::text, paid::text, credit_tx, paid_tx FROM claims WHERE job_row_id = ${job.id}
     ORDER BY beneficiary`;
  const roleOf = (addr: string) =>
    addr === a.provider.toLowerCase()
      ? "provider"
      : addr === a.evaluator.toLowerCase()
        ? "evaluator"
        : addr === a.platform.toLowerCase()
          ? "platform"
          : addr === a.vault.toLowerCase()
            ? "refund"
            : "unknown";

  const [evaluation] = await db<
    {
      decision: string;
      reason_code: string;
      subject_outcome: string;
      created_at: Date;
      reason_hash: string | null;
    }[]
  >`SELECT decision, reason_code, subject_outcome, created_at, reason_hash FROM evaluations
     WHERE job_row_id = ${job.id} AND decision <> 'INCONCLUSIVE'
       AND (${job.reason_hash}::text IS NULL OR reason_hash = ${job.reason_hash})
     ORDER BY run_no DESC LIMIT 1`;
  const [inconclusive] = await db<{ n: number }[]>`
    SELECT count(*)::int AS n FROM evaluations WHERE job_row_id = ${job.id} AND decision = 'INCONCLUSIVE'`;
  const [delivery] = await db<{ manifest: any; attempt_id: string; evidence_hash: string }[]>`
    SELECT manifest, attempt_id, evidence_hash FROM executions
     WHERE job_row_id = ${job.id} AND status = 'DELIVERED' AND evidence_hash = ${job.evidence_hash ?? ""}`;
  const files = delivery
    ? await db<{ name: string; sha256: string; bytes: number; deleted_at: Date | null }[]>`
        SELECT a.name, a.sha256, a.bytes, a.deleted_at FROM artifacts a JOIN executions e ON e.id = a.execution_id
         WHERE e.attempt_id = ${delivery.attempt_id} AND a.status = 'VERIFIED' ORDER BY a.name`
    : [];

  // ADR-012: under review terms the verdict is the reviewer's own; the receipt names the reviewer.
  const reviewTerms = a.schemaVersion === "2.0" ? a.review : undefined;
  const [review] = reviewTerms
    ? await db<
        {
          id: string;
          status: string;
          proposal_decision: string;
          proposal_reason: string;
          decision: string | null;
          reason_code: string | null;
          decided_at: Date | null;
        }[]
      >`SELECT id, status, proposal_decision, proposal_reason, decision, reason_code, decided_at FROM reviews
         WHERE job_row_id = ${job.id} ORDER BY created_at DESC LIMIT 1`
    : [];

  const settled = job.status === "COMPLETED" || job.status === "REJECTED";
  const decided = settled && evaluation;
  const worker = BigInt(a.price.worker);
  const evaluator = BigInt(a.price.evaluator);
  const platform = BigInt(a.price.platform);
  const path =
    job.status === "COMPLETED"
      ? "ACCEPTED"
      : job.status === "REJECTED"
        ? "REJECTED"
        : job.status === "EXPIRED"
          ? "EXPIRED"
          : null;

  return {
    type: "fedora.receipt",
    schemaVersion: a.schemaVersion,
    jobId: job.job_id,
    quoteId: job.quote_id,
    status: job.status,
    final: path !== null,
    chain: {
      chainId: a.chainId,
      token: a.token,
      tokenSymbol: "tUSD8",
      decimals: TUSD8_DECIMALS,
      escrow: opts.escrow,
      vault: a.vault,
      mandateId: a.mandateId,
    },
    commitments: {
      termsHash: job.terms_hash,
      serviceVersionHash: a.serviceVersionHash,
      // v1: the API-replay commitments; v2: the category and the exact profile version (ADR-010).
      ...(a.schemaVersion === "1.0"
        ? { testSuiteHash: a.testSuiteHash, targetRevision: a.revision }
        : { categoryId: a.categoryId, capability: a.capability, profile: a.profile }),
      evidenceHash: job.evidence_hash,
      verdictReasonHash: job.reason_hash,
    },
    fees: {
      worker: amount(worker),
      evaluator: amount(evaluator),
      platform: amount(platform),
      total: amount(worker + evaluator + platform),
      disclosure:
        "Accepted: worker, evaluator and platform fees are paid. Rejected: the evaluator fee is paid and the rest " +
        "is refunded to the vault. Expired: everything is refunded to the vault. Gas is paid separately by each sender.",
    },
    deadlines: {
      basis: "chain block time",
      deliveryDeadline: iso(a.deliveryDeadline),
      reviewDeadline: iso(a.reviewDeadline),
    },
    outcome: {
      settlementPath: path,
      deliveryVerdict: decided ? evaluation.decision : null,
      subjectOutcome: decided ? subjectOutcomeOf(a, evaluation.subject_outcome) : "NOT_ASSESSED",
      reasonCode: decided ? evaluation.reason_code : null,
      evaluatedAt: decided ? evaluation.created_at.toISOString() : null,
      inconclusiveEvaluations: inconclusive?.n ?? 0,
      profile: a.schemaVersion === "1.0" ? a.evaluationProfile : a.profile,
      evaluator: a.evaluator,
      ...(reviewTerms
        ? {
            review: {
              mode: reviewTerms.mode,
              reviewer: reviewTerms.reviewer,
              evaluatorOfRecord: "the reviewer signed the verdict with their own wallet",
              reviewId: review?.id ?? null,
              status: review?.status ?? "NOT_OPENED",
              automatedProposal: review
                ? { decision: review.proposal_decision, reasonCode: review.proposal_reason }
                : null,
              decision: review?.decision ?? null,
              decidedAt: review?.decided_at?.toISOString() ?? null,
              onNoDecision: reviewTerms.onNoDecision,
            },
          }
        : {}),
      meaning:
        path === "ACCEPTED"
          ? "The contracted inspection was delivered and reproduced. See subjectOutcome for what it found."
          : path === "REJECTED"
            ? "The delivery objectively failed the agreed checks (see reasonCode); the worker was not paid."
            : path === "EXPIRED"
              ? "No delivery or no verdict before the deadline; the full amount was refunded to the vault."
              : "Not final yet.",
    },
    transactions: {
      funding: job.funded_tx
        ? {
            txHash: job.funded_tx,
            blockNumber: job.funded_block,
            blockTime: iso(job.funded_at),
            explorerUrl: link(job.funded_tx),
          }
        : null,
      evidence: job.evidence_tx
        ? { txHash: job.evidence_tx, explorerUrl: link(job.evidence_tx) }
        : null,
      settlement: job.final_tx
        ? { txHash: job.final_tx, blockTime: iso(job.final_at), explorerUrl: link(job.final_tx) }
        : null,
    },
    claims: claims.map((c) => {
      const credited = BigInt(c.credited);
      const paid = BigInt(c.paid);
      return {
        role: roleOf(c.beneficiary),
        beneficiary: c.beneficiary,
        allocated: amount(credited),
        transferred: amount(paid),
        paid: credited > 0n && paid === credited,
        creditTx: c.credit_tx,
        claimTx: c.paid_tx,
        explorerUrl: link(c.paid_tx),
      };
    }),
    evidence: {
      availability: !job.evidence_hash
        ? "NOT_SUBMITTED"
        : !delivery
          ? "UNAVAILABLE"
          : files.some((f) => f.deleted_at)
            ? "PARTIALLY_DELETED"
            : "AVAILABLE",
      access:
        "Private. Downloadable by the buyer, the provider and the assigned evaluator through short-lived links.",
      files: files.map((f) => ({
        name: f.name,
        sha256: f.sha256,
        bytes: f.bytes,
        available: !f.deleted_at,
      })),
      providerClaimedTiming: delivery
        ? {
            startedAt: delivery.manifest?.startedAt ?? null,
            endedAt: delivery.manifest?.endedAt ?? null,
          }
        : null,
    },
    limitations: RECEIPT_LIMITATIONS,
  };
}

/** v1 stores the outcome label; v2 stores the profile's outcome object as canonical JSON (or a label). */
function subjectOutcomeOf(a: AnyAgreement, stored: string): unknown {
  if (a.schemaVersion === "1.0" || !stored.startsWith("{")) return stored;
  return JSON.parse(stored) as unknown;
}
