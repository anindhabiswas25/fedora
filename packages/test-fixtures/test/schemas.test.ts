import {
  agreementSemanticIssues,
  assertValidAgreement,
  evidenceSemanticIssues,
  validate,
} from "@fedora/schemas";
import { describe, expect, it } from "vitest";
import { sampleDocuments } from "../src/index.ts";

const docs = sampleDocuments();
const clone = <T>(x: T): T => structuredClone(x);

describe("schemas", () => {
  it("accepts the sample documents", () => {
    expect(validate("service-manifest", docs.manifest).ok).toBe(true);
    expect(validate("agreement", docs.agreement).ok).toBe(true);
    expect(validate("evidence-manifest", docs.evidence).ok).toBe(true);
    expect(validate("verdict", docs.verdict).ok).toBe(true);
    expect(evidenceSemanticIssues(docs.evidence)).toEqual([]);
    expect(() => assertValidAgreement(docs.agreement)).not.toThrow();
  });

  it("rejects unknown or privileged fields (AI-01)", () => {
    expect(validate("agreement", { ...docs.agreement, payoutOverride: "0x00" }).ok).toBe(false);
    expect(
      validate("quote-request", {
        serviceVersionId: "sv_01",
        targetRef: "tgt_1",
        suiteId: "s",
        mandateId: docs.agreement.mandateId,
        maxTotalBaseUnits: "1",
        requiredEvaluation: "api-replay-v1",
        transfer: true,
      }).ok,
    ).toBe(false);
  });

  it("forbids production scope and non-canonical amounts in P0", () => {
    const prod = clone(docs.agreement) as unknown as { scope: { production: boolean } };
    prod.scope.production = true;
    expect(validate("agreement", prod).ok).toBe(false);
    for (const amount of ["1.5", "-1", "01", ""]) {
      const a = clone(docs.agreement);
      a.price.worker = amount;
      expect(validate("agreement", a).ok, amount).toBe(false);
    }
  });

  it("enforces cross-field agreement rules", () => {
    const a = clone(docs.agreement);
    a.reviewDeadline = a.deliveryDeadline;
    a.evaluator = a.provider;
    const paths = agreementSemanticIssues(a).map((i) => i.path);
    expect(paths).toContain("/deliveryDeadline");
    expect(paths).toContain("/evaluator");
    expect(() => assertValidAgreement(a)).toThrow(/invalid agreement terms/);
  });

  it("keeps the verdict decision consistent with outcome and reason", () => {
    expect(validate("verdict", { ...docs.verdict, subjectOutcome: "NOT_ASSESSED" }).ok).toBe(false);
    expect(
      validate("verdict", {
        ...docs.verdict,
        decision: "REJECT",
        reasonCode: "REPLAY_MISMATCH",
        subjectOutcome: "NOT_ASSESSED",
      }).ok,
    ).toBe(true);
    expect(
      validate("verdict", {
        ...docs.verdict,
        decision: "REJECT",
        reasonCode: "ENVIRONMENT_DRIFT",
        subjectOutcome: "NOT_ASSESSED",
      }).ok,
    ).toBe(false);
    expect(
      validate("verdict", {
        ...docs.verdict,
        decision: "INCONCLUSIVE",
        reasonCode: "ENVIRONMENT_DRIFT",
        subjectOutcome: "NOT_ASSESSED",
      }).ok,
    ).toBe(true);
  });

  it("rejects path-like artifact names (SEC-06)", () => {
    const e = clone(docs.evidence);
    (e.files[0] as { name: string }).name = "../etc/passwd";
    expect(validate("evidence-manifest", e).ok).toBe(false);
  });

  it("checks evidence summary arithmetic", () => {
    const e = clone(docs.evidence);
    e.summary.passed = 3;
    expect(evidenceSemanticIssues(e)).toHaveLength(1);
  });
});
