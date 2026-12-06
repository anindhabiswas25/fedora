/**
 * Catalog status (PRD v2 §28, ADR-010 §10). A category, profile version or service version is labelled from
 * evidence, never by assertion: past `implemented`, every status needs a recorded evidence reference (a test
 * run, a release-evidence file or a transaction). Only tested statuses are hireable.
 */
export const CATALOG_STATUSES = [
  "planned",
  "implemented",
  "tested_local",
  "tested_aevum",
  "active_testnet",
  "approved_pilot",
  "suspended",
] as const;
export type CatalogStatusValue = (typeof CATALOG_STATUSES)[number];

/** The forward path; `suspended` can be entered from anywhere and left only by re-testing. */
const FORWARD: CatalogStatusValue[] = [
  "planned",
  "implemented",
  "tested_local",
  "tested_aevum",
  "active_testnet",
  "approved_pilot",
];

/** A planned or merely implemented capability is never hireable (PRD v2 M-02). */
export const HIREABLE_STATUSES: ReadonlySet<CatalogStatusValue> = new Set([
  "tested_local",
  "tested_aevum",
  "active_testnet",
  "approved_pilot",
]);

export function isHireableStatus(status: CatalogStatusValue): boolean {
  return HIREABLE_STATUSES.has(status);
}

export function catalogStatusNeedsEvidence(status: CatalogStatusValue): boolean {
  return status !== "planned" && status !== "implemented";
}

/**
 * Allowed moves: one step forward at a time (no skipping a gate), any status to `suspended`, and
 * `suspended` back to `tested_local` only (it must be re-tested before it is hireable on a public chain).
 * `approved_pilot` is a separate commercial gate (real-money release gates) and is never set by tooling
 * alone; the API refuses it (see `catalogTransitionError`).
 */
export function canTransitionCatalog(from: CatalogStatusValue, to: CatalogStatusValue): boolean {
  if (from === to) return false;
  if (to === "suspended") return true;
  if (from === "suspended") return to === "tested_local";
  const i = FORWARD.indexOf(from);
  return i >= 0 && FORWARD[i + 1] === to;
}

/** A reason the move is refused, or null. */
export function catalogTransitionError(
  from: CatalogStatusValue,
  to: CatalogStatusValue,
  evidence: string | null | undefined,
): string | null {
  if (!canTransitionCatalog(from, to)) return `cannot move from ${from} to ${to}`;
  if (to === "approved_pilot")
    return "approved_pilot needs the real-money release gates (audit, legal, chain readiness)";
  if (catalogStatusNeedsEvidence(to) && to !== "suspended" && !evidence?.trim())
    return `${to} needs an evidence reference`;
  return null;
}
