/**
 * Procurement eligibility and ranking (PRD §10, FR-04). Eligibility is a hard filter that runs before any
 * ranking: a candidate that fails any check is never offered, and nothing is silently downgraded. Every
 * failure carries a reason code so the API can log the policy decision (PRD §09).
 */

export type DataClass = "public" | "internal" | "confidential" | "restricted";
const DATA_CLASS_RANK: Record<DataClass, number> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3,
};

export type EligibilityReason =
  | "SERVICE_NOT_ACTIVE"
  | "QUALIFICATION_MISSING_OR_EXPIRED"
  | "CAPABILITY_MISMATCH"
  | "PROFILE_MISMATCH"
  | "DATA_CLASS_EXCEEDS_SERVICE_LIMIT"
  | "TUPLE_NOT_APPROVED_BY_MANDATE"
  | "AT_CAPACITY"
  | "OVER_BUDGET";

export interface Candidate {
  serviceVersionId: string;
  serviceId: string;
  serviceVersionHash: `0x${string}`;
  status: string;
  capability: string;
  evaluationProfile: string;
  dataClassMax: DataClass;
  priceBaseUnits: bigint;
  /** Unix seconds; null when there is no QUALIFIED assessment. */
  qualificationExpiresAt: number | null;
  /**
   * Observed qualification quality as raw counts (PRD §19: no invented percentages). Null when the
   * service has no observed record yet; such services rank after measured ones.
   */
  quality: { validDeliveries: number; trials: number } | null;
  maxConcurrency: number;
  /** Quotes or jobs currently holding this version's capacity. */
  inFlight: number;
}

export interface EligibilityRequest {
  /** Unix seconds. */
  now: number;
  capability?: string;
  evaluationProfile?: string;
  dataClass?: DataClass;
  /** Evaluator + platform fees added on top of the provider price. */
  extraFees?: bigint;
  maxTotal?: bigint;
  /** serviceVersionHash values approved for the buyer's mandate; omitted means "not checked here". */
  approvedServiceHashes?: ReadonlySet<string>;
}

export type EligibilityResult =
  | { eligible: true }
  | { eligible: false; reasons: EligibilityReason[] };

export function checkEligibility(c: Candidate, req: EligibilityRequest): EligibilityResult {
  const reasons: EligibilityReason[] = [];
  if (c.status !== "ACTIVE") reasons.push("SERVICE_NOT_ACTIVE");
  if (c.qualificationExpiresAt === null || c.qualificationExpiresAt <= req.now)
    reasons.push("QUALIFICATION_MISSING_OR_EXPIRED");
  if (req.capability !== undefined && c.capability !== req.capability)
    reasons.push("CAPABILITY_MISMATCH");
  if (req.evaluationProfile !== undefined && c.evaluationProfile !== req.evaluationProfile)
    reasons.push("PROFILE_MISMATCH");
  if (
    req.dataClass !== undefined &&
    DATA_CLASS_RANK[req.dataClass] > DATA_CLASS_RANK[c.dataClassMax]
  )
    reasons.push("DATA_CLASS_EXCEEDS_SERVICE_LIMIT");
  if (
    req.approvedServiceHashes !== undefined &&
    !req.approvedServiceHashes.has(c.serviceVersionHash)
  )
    reasons.push("TUPLE_NOT_APPROVED_BY_MANDATE");
  if (c.inFlight >= c.maxConcurrency) reasons.push("AT_CAPACITY");
  if (req.maxTotal !== undefined && c.priceBaseUnits + (req.extraFees ?? 0n) > req.maxTotal)
    reasons.push("OVER_BUDGET");
  return reasons.length === 0 ? { eligible: true } : { eligible: false, reasons };
}

export interface RankingPreferences {
  /** Service IDs the buyer prefers, most preferred first. */
  preferredServiceIds?: readonly string[];
}

/**
 * P0 deterministic ordering (PRD §10): explicit preference, then price (lower first), then observed
 * qualification quality (higher first; compared as exact fractions, unmeasured last), then service ID,
 * then service version ID as the final stable tie-break.
 */
export function rankCandidates<T extends Candidate>(
  candidates: readonly T[],
  prefs: RankingPreferences = {},
): T[] {
  const preference = (c: Candidate): number => {
    const i = prefs.preferredServiceIds?.indexOf(c.serviceId) ?? -1;
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...candidates].sort((a, b) => {
    const p = preference(a) - preference(b);
    if (p !== 0) return p;
    if (a.priceBaseUnits !== b.priceBaseUnits) return a.priceBaseUnits < b.priceBaseUnits ? -1 : 1;
    const q = compareQuality(a.quality, b.quality);
    if (q !== 0) return q;
    if (a.serviceId !== b.serviceId) return a.serviceId < b.serviceId ? -1 : 1;
    return a.serviceVersionId < b.serviceVersionId
      ? -1
      : a.serviceVersionId > b.serviceVersionId
        ? 1
        : 0;
  });
}

/** Higher valid-delivery ratio first, compared by cross-multiplication (no floating point). */
function compareQuality(a: Candidate["quality"], b: Candidate["quality"]): number {
  const valid = (q: Candidate["quality"]) => q !== null && q.trials > 0;
  if (!valid(a) || !valid(b)) return valid(a) ? -1 : valid(b) ? 1 : 0;
  const lhs = BigInt(a!.validDeliveries) * BigInt(b!.trials);
  const rhs = BigInt(b!.validDeliveries) * BigInt(a!.trials);
  return lhs > rhs ? -1 : lhs < rhs ? 1 : 0;
}
