/**
 * Off-chain mirror of the vault's funding rule (PRD §09). The contract is the authority; this check runs
 * before a quote is issued so a buyer is never handed a quote the vault would reject, and so every denial
 * has a logged reason. All amounts are token base units (bigint); all times are Unix seconds.
 *
 *   ALLOW fund iff
 *     caller == mandate.agent OR caller == vault.owner
 *     AND mandate.active AND now in validityWindow
 *     AND approved(serviceHash, provider, evaluator)
 *     AND total > 0 AND total <= perJobCap
 *     AND cumulativeReservedGross + total <= totalCap
 *     AND dayReservedGross[UTC day] + total <= dailyCap
 *     AND availableVaultBalance >= total
 *     AND now < deliveryDeadline < reviewDeadline <= now + maxJobDuration
 *
 * Signature and quote-expiry checks happen where the signature exists (quote signing, funding).
 */

export type AuthorityReason =
  | "MANDATE_NOT_FOUND"
  | "MANDATE_INACTIVE"
  | "MANDATE_NOT_YET_VALID"
  | "MANDATE_EXPIRED"
  | "CALLER_NOT_AUTHORIZED"
  | "TUPLE_NOT_APPROVED"
  | "ZERO_TOTAL"
  | "PER_JOB_CAP_EXCEEDED"
  | "TOTAL_CAP_EXCEEDED"
  | "DAILY_CAP_EXCEEDED"
  | "INSUFFICIENT_VAULT_BALANCE"
  | "DEADLINE_ORDER_INVALID"
  | "JOB_DURATION_EXCEEDED";

export interface MandateState {
  exists: boolean;
  active: boolean;
  agent: string;
  validFrom: bigint;
  validUntil: bigint;
  maxJobDuration: bigint;
  totalCap: bigint;
  dailyCap: bigint;
  perJobCap: bigint;
  cumulativeReserved: bigint;
  /** Reserved gross for the UTC day containing `now`. */
  dailyReserved: bigint;
  vaultOwner: string;
  vaultAvailable: bigint;
  tupleApproved: boolean;
}

export interface FundingIntent {
  now: bigint;
  caller: string;
  total: bigint;
  deliveryDeadline: bigint;
  reviewDeadline: bigint;
}

export const SECONDS_PER_DAY = 86_400n;

/** UTC day bucket used by the vault: floor(timestamp / 86400). */
export function utcDay(timestamp: bigint): bigint {
  return timestamp / SECONDS_PER_DAY;
}

export function checkFundingAuthority(m: MandateState, f: FundingIntent): AuthorityReason[] {
  if (!m.exists) return ["MANDATE_NOT_FOUND"];
  const reasons: AuthorityReason[] = [];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (!m.active) reasons.push("MANDATE_INACTIVE");
  // The vault treats validUntil as exclusive (docs/step-2-money-layer.md).
  if (f.now < m.validFrom) reasons.push("MANDATE_NOT_YET_VALID");
  if (f.now >= m.validUntil) reasons.push("MANDATE_EXPIRED");
  if (!same(f.caller, m.agent) && !same(f.caller, m.vaultOwner))
    reasons.push("CALLER_NOT_AUTHORIZED");
  if (!m.tupleApproved) reasons.push("TUPLE_NOT_APPROVED");
  if (f.total === 0n) reasons.push("ZERO_TOTAL");
  if (f.total > m.perJobCap) reasons.push("PER_JOB_CAP_EXCEEDED");
  if (m.cumulativeReserved + f.total > m.totalCap) reasons.push("TOTAL_CAP_EXCEEDED");
  if (m.dailyReserved + f.total > m.dailyCap) reasons.push("DAILY_CAP_EXCEEDED");
  if (m.vaultAvailable < f.total) reasons.push("INSUFFICIENT_VAULT_BALANCE");
  if (!(f.now < f.deliveryDeadline && f.deliveryDeadline < f.reviewDeadline))
    reasons.push("DEADLINE_ORDER_INVALID");
  if (f.reviewDeadline > f.now + m.maxJobDuration) reasons.push("JOB_DURATION_EXCEEDED");
  return reasons;
}
