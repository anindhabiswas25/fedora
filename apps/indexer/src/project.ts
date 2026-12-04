/**
 * Pure job projection (PRD §23). A job's off-chain state is a function of its CANONICAL JobEscrow events
 * in chain order, so a reorg is handled by dropping orphaned events and deriving again. Nothing here
 * trusts a client-reported transaction hash.
 */
export type EventName =
  | "JobFunded"
  | "EvidenceSubmitted"
  | "JobFinalized"
  | "ClaimCredited"
  | "ClaimPaid";

export interface IndexedEvent {
  name: EventName;
  blockNumber: bigint;
  blockTime: bigint;
  logIndex: number;
  txHash: string;
  /** Decoded args; uint256 values as decimal strings, addresses and hashes lowercase. */
  args: Record<string, string>;
}

/** What the platform agreed to: a JobFunded with anything else is not this job. */
export interface ExpectedTerms {
  termsHash: string;
  vault: string;
  provider: string;
}

export type ProjectedStatus =
  | "FUNDING_PENDING"
  | "FUNDED"
  | "SUBMITTED"
  | "COMPLETED"
  | "REJECTED"
  | "EXPIRED";

export interface ClaimProjection {
  credited: bigint;
  paid: bigint;
  creditTx: string | null;
  paidTx: string | null;
}

export interface JobProjection {
  status: ProjectedStatus;
  termsMismatch: boolean;
  fundedTx: string | null;
  fundedBlock: bigint | null;
  fundedAt: bigint | null;
  evidenceHash: string | null;
  evidenceTx: string | null;
  finalTx: string | null;
  finalAt: bigint | null;
  reasonHash: string | null;
  claims: Map<string, ClaimProjection>;
}

/** JobEscrow.Status enum order (frozen in @fedora/domain OnChainJobStatus). */
const FINAL: Record<string, ProjectedStatus> = {
  "3": "COMPLETED",
  "4": "REJECTED",
  "5": "EXPIRED",
};

export function emptyProjection(): JobProjection {
  return {
    status: "FUNDING_PENDING",
    termsMismatch: false,
    fundedTx: null,
    fundedBlock: null,
    fundedAt: null,
    evidenceHash: null,
    evidenceTx: null,
    finalTx: null,
    finalAt: null,
    reasonHash: null,
    claims: new Map(),
  };
}

export function compareEvents(a: IndexedEvent, b: IndexedEvent): number {
  if (a.blockNumber !== b.blockNumber) return a.blockNumber < b.blockNumber ? -1 : 1;
  return a.logIndex - b.logIndex;
}

/**
 * Folds canonical events into a projection. Events that do not fit the contract's lifecycle (which the
 * contract itself makes impossible) are ignored rather than trusted, and reported in `anomalies`.
 */
export function deriveJob(
  events: readonly IndexedEvent[],
  expected: ExpectedTerms,
): { projection: JobProjection; anomalies: string[] } {
  const p = emptyProjection();
  const anomalies: string[] = [];
  const ordered = [...events].sort(compareEvents);
  for (const e of ordered) {
    switch (e.name) {
      case "JobFunded": {
        if (p.fundedTx !== null) {
          anomalies.push(`duplicate JobFunded in ${e.txHash}`);
          break;
        }
        const matches =
          e.args.termsHash === expected.termsHash.toLowerCase() &&
          e.args.vault === expected.vault.toLowerCase() &&
          e.args.provider === expected.provider.toLowerCase();
        if (!matches) {
          p.termsMismatch = true;
          anomalies.push(`JobFunded in ${e.txHash} does not match the agreed terms`);
          break;
        }
        p.status = "FUNDED";
        p.fundedTx = e.txHash;
        p.fundedBlock = e.blockNumber;
        p.fundedAt = e.blockTime;
        break;
      }
      case "EvidenceSubmitted":
        if (p.status !== "FUNDED") {
          anomalies.push(`EvidenceSubmitted while ${p.status}`);
          break;
        }
        p.status = "SUBMITTED";
        p.evidenceHash = e.args.evidenceHash ?? null;
        p.evidenceTx = e.txHash;
        break;
      case "JobFinalized": {
        const next = FINAL[e.args.status ?? ""];
        const allowed =
          next === "EXPIRED"
            ? p.status === "FUNDED" || p.status === "SUBMITTED"
            : p.status === "SUBMITTED";
        if (!next || !allowed) {
          anomalies.push(`JobFinalized(${e.args.status}) while ${p.status}`);
          break;
        }
        p.status = next;
        p.finalTx = e.txHash;
        p.finalAt = e.blockTime;
        p.reasonHash = next === "EXPIRED" ? null : (e.args.reasonHash ?? null);
        break;
      }
      case "ClaimCredited":
      case "ClaimPaid": {
        if (p.fundedTx === null) {
          anomalies.push(`${e.name} before funding`);
          break;
        }
        const who = (e.args.beneficiary ?? "").toLowerCase();
        const c = p.claims.get(who) ?? { credited: 0n, paid: 0n, creditTx: null, paidTx: null };
        const amount = BigInt(e.args.amount ?? "0");
        if (e.name === "ClaimCredited") {
          c.credited += amount;
          c.creditTx = e.txHash;
        } else {
          c.paid += amount;
          c.paidTx = e.txHash;
        }
        p.claims.set(who, c);
        break;
      }
    }
  }
  return { projection: p, anomalies };
}

/** Public event types implied by moving from one projected status to another, in lifecycle order. */
export function transitionEvents(
  from: ProjectedStatus,
  to: ProjectedStatus,
): ("job.funding_confirmed" | "job.evidence_confirmed" | "job.finalized" | "job.expired")[] {
  const rank: Record<ProjectedStatus, number> = {
    FUNDING_PENDING: 0,
    FUNDED: 1,
    SUBMITTED: 2,
    COMPLETED: 3,
    REJECTED: 3,
    EXPIRED: 3,
  };
  if (rank[to] <= rank[from]) return [];
  const out: ReturnType<typeof transitionEvents> = [];
  if (rank[from] < 1 && rank[to] >= 1) out.push("job.funding_confirmed");
  if (rank[from] < 2 && (to === "SUBMITTED" || to === "COMPLETED" || to === "REJECTED"))
    out.push("job.evidence_confirmed");
  if (to === "COMPLETED" || to === "REJECTED") out.push("job.finalized");
  if (to === "EXPIRED") out.push("job.expired");
  return out;
}
