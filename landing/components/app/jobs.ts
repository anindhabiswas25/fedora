import { relative } from "@/lib/format";

export interface JobStatus {
  jobId: string;
  quoteId: string;
  status: "FUNDING_PENDING" | "FUNDED" | "SUBMITTED" | "COMPLETED" | "REJECTED" | "EXPIRED";
  dispatch: "NOT_DISPATCHED" | "DISPATCHED" | "STOPPED";
  termsHash: string;
  evidenceHash: string | null;
  deliveryDeadline: number;
  reviewDeadline: number;
  chain: { fundedTx: string | null; fundedBlock: string | null; evidenceTx: string | null; finalTx: string | null };
  latestAttempt: { attemptId: string; attemptNo: number; status: string } | null;
  reportedFundingTxs: { txHash: string; observation: string }[];
  note?: string;
  updatedAt: string;
}


/** Plain-language next step for a job, from its state alone (the job page shows the full picture). */
export function nextStep(j: JobStatus, nowS = Date.now() / 1000): string {
  switch (j.status) {
    case "FUNDING_PENDING":
      return "Waiting for the funding transaction to confirm. Don't send another.";
    case "FUNDED":
      return j.deliveryDeadline < nowS
        ? "Delivery deadline passed: anyone can expire the job on chain for a full refund."
        : `Provider is working. Delivery due ${relative(j.deliveryDeadline)}.`;
    case "SUBMITTED":
      return j.reviewDeadline < nowS ? "Review deadline passed: check settlement." : "Delivered. Waiting for the evaluator's verdict.";
    case "COMPLETED":
      return "Accepted. Payouts are allocated; see the receipt for what is claimed.";
    case "REJECTED":
      return "Rejected. The evaluator fee is allocated; the rest is refundable to the buyer's vault.";
    case "EXPIRED":
      return "Expired. The full reservation is refundable to the buyer's vault.";
  }
}

/** The commercial receipt (GET /v2/jobs/{id}/receipt), as the buyer SDK types it. */
export interface Amount {
  baseUnits: string;
  display: string;
}
export interface Receipt {
  type: "fedora.receipt";
  jobId: string;
  quoteId: string;
  status: JobStatus["status"];
  final: boolean;
  chain: { chainId: number; token: string; tokenSymbol: string; decimals: number; escrow: string; vault: string; mandateId: string };
  commitments: Record<string, string | null | { id: string; version: string; hash: string }>;
  fees: { worker: Amount; evaluator: Amount; platform: Amount; total: Amount; disclosure: string };
  deadlines: { basis: string; deliveryDeadline: string; reviewDeadline: string };
  outcome: {
    settlementPath: "ACCEPTED" | "REJECTED" | "EXPIRED" | null;
    deliveryVerdict: "ACCEPT" | "REJECT" | null;
    subjectOutcome: string | Record<string, unknown>;
    reasonCode: string | null;
    evaluatedAt: string | null;
    inconclusiveEvaluations: number;
    profile: string | { id: string; version: string; hash: string };
    evaluator: string;
    meaning: string;
  };
  transactions: {
    funding: { txHash: string; explorerUrl: string | null } | null;
    evidence: { txHash: string; explorerUrl: string | null } | null;
    settlement: { txHash: string; explorerUrl: string | null } | null;
  };
  claims: { role: string; beneficiary: string; allocated: Amount; transferred: Amount; paid: boolean; creditTx: string | null; claimTx: string | null; explorerUrl: string | null }[];
  evidence: {
    availability: "NOT_SUBMITTED" | "UNAVAILABLE" | "PARTIALLY_DELETED" | "AVAILABLE";
    access: string;
    files: { name: string; sha256: string; bytes: number; available: boolean }[];
    providerClaimedTiming: { startedAt: string | null; endedAt: string | null } | null;
  };
  limitations: string[];
}

export interface ArtifactList {
  jobId: string;
  evidenceHash: string | null;
  files: { name: string; sha256: string; bytes: number; mediaType: string; attemptId: string; available: boolean }[];
}

/** Turns the API's presigned URL (its own public base URL) into the site's proxied download path. */
export function proxiedArtifactUrl(url: string): string | null {
  const m = /\/v[12]\/artifacts\/([A-Za-z0-9_.:~@-]{1,200})$/.exec(url);
  return m ? `/api/fedora/v1/artifacts/${m[1]}` : null;
}
