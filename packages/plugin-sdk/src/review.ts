/**
 * Human review as evaluator of record (ADR-012; PRD v2 §12.1 A4, §18.4). Under review terms the platform's
 * automated checks produce a proposal that is never signed. The reviewer named in the agreement signs the
 * final verdict with their own wallet, and that verdict is built here, deterministically, from the
 * proposal and the reviewer's decision. The API rebuilds it before it accepts a signature, so a reviewer
 * cannot change the automated checks, and these rules always apply:
 *
 *   - Deterministic checks take precedence: the reviewer may ACCEPT only a proposal that passed every
 *     automated check (an ACCEPT proposal). The reviewer may REJECT any proposal.
 *   - An INCONCLUSIVE proposal can be rejected or left to expire (refund); it cannot be accepted.
 *   - The record adds one check, `review.human`, and the mode `a4-human-review`; the subject outcome is the
 *     automated one on ACCEPT and null on REJECT.
 */
import type { VerdictRecordV2 } from "@fedora/schemas";

export interface ReviewDecision {
  decision: "ACCEPT" | "REJECT";
  /** For REJECT: an upper-case reason code. Defaults to the proposal's own reason, else REVIEWER_REJECTED. */
  reasonCode?: string;
  /** The reviewer's short justification; committed in the record (only its hash goes on chain). */
  note: string;
  /** ISO-8601 time of the decision. */
  evaluatedAt: string;
  /** Unix seconds; at most the agreement's reviewDeadline. */
  validUntil: number;
}

const REASON = /^[A-Z][A-Z0-9_]{1,63}$/;

export class ReviewRuleError extends Error {}

export function reviewedVerdict(proposal: VerdictRecordV2, d: ReviewDecision): VerdictRecordV2 {
  if (d.note.length < 1 || d.note.length > 1000)
    throw new ReviewRuleError("the note must be 1 to 1000 characters");
  if (proposal.checks.some((c) => c.id === "review.human"))
    throw new ReviewRuleError("the proposal already carries a review check");
  const modes = proposal.assuranceModes.includes("a4-human-review")
    ? proposal.assuranceModes
    : [...proposal.assuranceModes, "a4-human-review" as const];
  if (d.decision === "ACCEPT") {
    if (proposal.deliveryDecision !== "ACCEPT" || proposal.subjectOutcome === null)
      throw new ReviewRuleError(
        `only a proposal that passed every automated check can be accepted (this one is ${proposal.deliveryDecision}/${proposal.reasonCode})`,
      );
    return {
      ...proposal,
      assuranceModes: modes,
      checks: [
        ...proposal.checks,
        { id: "review.human", result: "PASS", reasonCode: "OK", evidenceRefs: [], detail: d.note },
      ],
      evaluatedAt: d.evaluatedAt,
      validUntil: d.validUntil,
    };
  }
  const reasonCode =
    d.reasonCode ??
    (proposal.deliveryDecision === "REJECT" ? proposal.reasonCode : "REVIEWER_REJECTED");
  if (!REASON.test(reasonCode) || reasonCode === "DELIVERED")
    throw new ReviewRuleError("reasonCode must be an upper-case code other than DELIVERED");
  return {
    ...proposal,
    deliveryDecision: "REJECT",
    subjectOutcome: null,
    reasonCode,
    assuranceModes: modes,
    checks: [
      ...proposal.checks,
      { id: "review.human", result: "FAIL", reasonCode, evidenceRefs: [], detail: d.note },
    ],
    evaluatedAt: d.evaluatedAt,
    validUntil: d.validUntil,
  };
}
