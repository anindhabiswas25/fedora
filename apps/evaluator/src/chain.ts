import { jobEscrowAbi, quoteFromAgreement } from "@fedora/qday";
import type { AnyAgreement } from "@fedora/schemas";
import { type Address, encodeFunctionData, type Hex, type PublicClient } from "viem";
import type { SignedVerdict } from "./signer.ts";

/**
 * The evaluator's trusted inputs come from JobEscrow, never from the provider (PRD §18): the job must be
 * SUBMITTED, name this evaluator, and carry exactly the agreed terms and fees.
 */
export const JOB_STATUS = [
  "NONE",
  "FUNDED",
  "SUBMITTED",
  "COMPLETED",
  "REJECTED",
  "EXPIRED",
] as const;
export type JobStatus = (typeof JOB_STATUS)[number];

export type OnChainRead =
  | { ok: true; job: { status: "SUBMITTED"; evidenceHash: Hex; termsHash: Hex } }
  | {
      ok: false;
      reason: "NOT_SUBMITTED" | "WRONG_EVALUATOR" | "TERMS_MISMATCH";
      status: JobStatus;
    };

export async function readSubmittedJob(
  client: PublicClient,
  escrow: Address,
  agreement: AnyAgreement,
  evaluator: Address,
): Promise<OnChainRead> {
  const job = await client.readContract({
    address: escrow,
    abi: jobEscrowAbi,
    functionName: "getJob",
    args: [agreement.jobId],
  });
  const status = JOB_STATUS[Number(job.status)] ?? "NONE";
  if (status !== "SUBMITTED") return { ok: false, reason: "NOT_SUBMITTED", status };
  if (job.evaluator.toLowerCase() !== evaluator.toLowerCase())
    return { ok: false, reason: "WRONG_EVALUATOR", status };
  const q = quoteFromAgreement(agreement);
  if (
    job.termsHash !== q.termsHash ||
    job.provider.toLowerCase() !== q.provider.toLowerCase() ||
    job.vault.toLowerCase() !== q.vault.toLowerCase() ||
    job.serviceVersionHash !== q.serviceVersionHash ||
    job.workerFee !== q.workerFee ||
    job.evaluatorFee !== q.evaluatorFee ||
    job.platformFee !== q.platformFee ||
    BigInt(job.reviewDeadline) !== q.reviewDeadline
  ) {
    return { ok: false, reason: "TERMS_MISMATCH", status };
  }
  return {
    ok: true,
    job: { status: "SUBMITTED", evidenceHash: job.evidenceHash, termsHash: job.termsHash },
  };
}

/** Calldata for JobEscrow.settle. Any relayer may send it; it cannot change amounts or the decision. */
export function settleCalldata(v: SignedVerdict): Hex {
  return encodeFunctionData({
    abi: jobEscrowAbi,
    functionName: "settle",
    args: [v.message.jobId, v.message, v.signature],
  });
}
