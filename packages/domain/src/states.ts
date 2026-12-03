/**
 * State machines (PRD §07, §13). The on-chain numbering is frozen: JobEscrow (Step 2) MUST use the same
 * enum order, and the golden vectors pin it.
 */

export const OnChainJobStatus = {
  NONE: 0,
  FUNDED: 1,
  SUBMITTED: 2,
  COMPLETED: 3,
  REJECTED: 4,
  EXPIRED: 5,
} as const;
export type OnChainJobStatus = keyof typeof OnChainJobStatus;

/** On-chain verdict decision. INCONCLUSIVE never goes on-chain (PRD §06, §13). */
export const VerdictDecision = { ACCEPT: 1, REJECT: 2 } as const;
export type VerdictDecision = keyof typeof VerdictDecision;
export type EvaluationOutcome = VerdictDecision | "INCONCLUSIVE";

/** Off-chain job lifecycle; it ends in the on-chain states once funding is confirmed. */
export type JobState =
  | "QUOTED"
  | "QUOTE_EXPIRED"
  | "AUTHORIZED"
  | "FUNDING_PENDING"
  | "FUNDING_FAILED"
  | Exclude<OnChainJobStatus, "NONE">;

const JOB_TRANSITIONS: Record<JobState, readonly JobState[]> = {
  QUOTED: ["AUTHORIZED", "QUOTE_EXPIRED"],
  QUOTE_EXPIRED: [],
  AUTHORIZED: ["FUNDING_PENDING", "QUOTE_EXPIRED"],
  FUNDING_PENDING: ["FUNDED", "FUNDING_FAILED"],
  FUNDING_FAILED: [],
  FUNDED: ["SUBMITTED", "EXPIRED"],
  SUBMITTED: ["COMPLETED", "REJECTED", "EXPIRED"],
  COMPLETED: [],
  REJECTED: [],
  EXPIRED: [],
};

export type ProviderServiceState =
  | "DRAFT"
  | "ENDPOINT_VERIFIED"
  | "QUALIFYING"
  | "QUALIFIED"
  | "FAILED"
  | "ACTIVE"
  | "SUSPENDED"
  | "EXPIRED"
  | "RETIRED";

/**
 * PRD §07 plus one documented assumption: SUSPENDED or EXPIRED services return only through
 * requalification (QUALIFYING), which creates a new immutable assessment. RETIRED and FAILED are terminal.
 */
const PROVIDER_TRANSITIONS: Record<ProviderServiceState, readonly ProviderServiceState[]> = {
  DRAFT: ["ENDPOINT_VERIFIED"],
  ENDPOINT_VERIFIED: ["QUALIFYING"],
  QUALIFYING: ["QUALIFIED", "FAILED"],
  QUALIFIED: ["ACTIVE"],
  FAILED: [],
  ACTIVE: ["SUSPENDED", "EXPIRED", "RETIRED"],
  SUSPENDED: ["QUALIFYING", "RETIRED"],
  EXPIRED: ["QUALIFYING", "RETIRED"],
  RETIRED: [],
};

export function canTransitionJob(from: JobState, to: JobState): boolean {
  return JOB_TRANSITIONS[from].includes(to);
}

export function canTransitionProvider(
  from: ProviderServiceState,
  to: ProviderServiceState,
): boolean {
  return PROVIDER_TRANSITIONS[from].includes(to);
}

export function isTerminalJobState(state: JobState): boolean {
  return JOB_TRANSITIONS[state].length === 0;
}
