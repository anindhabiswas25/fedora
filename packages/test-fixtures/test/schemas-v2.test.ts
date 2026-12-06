import { readFileSync } from "node:fs";
import { ERROR_CODES, ERROR_CODES_V2, FedoraError, v1ErrorCode } from "@fedora/domain";
import {
  evidenceHash,
  profileVersionHash,
  quoteFromAgreement,
  reasonHash,
  serviceVersionHash,
  termsHash,
} from "@fedora/qday";
import {
  agreementV2SemanticIssues,
  assertValidAnyAgreement,
  evidenceV2SemanticIssues,
  serviceManifestV2Issues,
  validate,
  verdictV2SemanticIssues,
} from "@fedora/schemas";
import { describe, expect, it } from "vitest";
import { buildVectorsV2, sampleDocuments, sampleDocumentsV2 } from "../src/index.ts";

const d = sampleDocumentsV2();
const v1 = sampleDocuments();
const clone = <T>(x: T): T => structuredClone(x);
const vectors = JSON.parse(
  readFileSync(new URL("../typed-data-vectors/vectors-v2.json", import.meta.url), "utf8"),
);

describe("v2 schemas (ADR-010)", () => {
  it("accept the v2 sample documents", () => {
    expect(validate("v2/category", d.category).ok).toBe(true);
    expect(validate("v2/profile-version", d.profile).ok).toBe(true);
    expect(validate("v2/service-manifest", d.manifest).ok).toBe(true);
    expect(validate("v2/agreement", d.agreement).ok).toBe(true);
    expect(validate("v2/evidence-manifest", d.evidence).ok).toBe(true);
    expect(validate("v2/verdict", d.verdict).ok).toBe(true);
    expect(agreementV2SemanticIssues(d.agreement)).toEqual([]);
  });

  it("never accept a v1 document as v2 or a v2 document as v1", () => {
    expect(validate("agreement", d.agreement).ok).toBe(false);
    expect(validate("service-manifest", d.manifest).ok).toBe(false);
    expect(validate("evidence-manifest", d.evidence).ok).toBe(false);
    expect(validate("verdict", d.verdict).ok).toBe(false);
    expect(validate("v2/agreement", v1.agreement).ok).toBe(false);
    expect(validate("v2/service-manifest", v1.manifest).ok).toBe(false);
  });

  it("pick the agreement version by schemaVersion", () => {
    expect(assertValidAnyAgreement(d.agreement).schemaVersion).toBe("2.0");
    expect(assertValidAnyAgreement(v1.agreement).schemaVersion).toBe("1.0");
  });

  it("build the same on-chain Quote from either agreement shape", () => {
    const q = quoteFromAgreement(d.agreement);
    expect(q.termsHash).toBe(termsHash(d.agreement));
    expect(q.workerFee).toBe(1_600_000n);
    expect(q.serviceVersionHash).toBe(serviceVersionHash(d.manifest));
  });

  it("reject unknown fields and production scope", () => {
    expect(validate("v2/agreement", { ...d.agreement, payoutOverride: "0x00" }).ok).toBe(false);
    const prod = clone(d.agreement) as unknown as { scope: { production: boolean } };
    prod.scope.production = true;
    expect(validate("v2/agreement", prod).ok).toBe(false);
    expect(
      validate("v2/intent", { type: "fedora.intent", schemaVersion: "2.0", transfer: true }).ok,
    ).toBe(false);
  });

  it("require an endpoint for an external runtime", () => {
    const m = clone(d.manifest);
    delete m.runtime.endpoint;
    expect(validate("v2/service-manifest", m).ok).toBe(false);
    m.runtime.tier = "private";
    expect(validate("v2/service-manifest", m).ok).toBe(true);
  });

  it("deny restricted risk and non-public data to an external runtime", () => {
    const a = clone(d.agreement);
    a.riskTier = "restricted";
    a.dataPolicy.class = "confidential";
    const paths = agreementV2SemanticIssues(a).map((i) => i.path);
    expect(paths).toEqual(["/riskTier", "/dataPolicy/class"]);
    const m = clone(d.manifest);
    m.riskTier = "restricted";
    expect(serviceManifestV2Issues(m).map((i) => i.path)).toContain("/riskTier");
  });

  it("keep the shared financial rules (fees, deadlines, distinct roles)", () => {
    const a = clone(d.agreement);
    a.evaluator = a.provider;
    a.deliveryDeadline = a.reviewDeadline;
    const paths = agreementV2SemanticIssues(a).map((i) => i.path);
    expect(paths).toContain("/evaluator");
    expect(paths).toContain("/deliveryDeadline");
  });

  it("separate the delivery decision from the subject outcome", () => {
    const rejected = clone(d.verdict);
    rejected.deliveryDecision = "REJECT";
    expect(validate("v2/verdict", rejected).ok).toBe(false); // still DELIVERED with an outcome
    rejected.reasonCode = "OUTPUT_MISMATCH";
    rejected.subjectOutcome = null;
    expect(validate("v2/verdict", rejected).ok).toBe(true);
    expect(verdictV2SemanticIssues(rejected)).toEqual([
      { path: "/checks", message: "REJECT requires a failed check" },
    ]);
    const accepted = clone(d.verdict);
    accepted.subjectOutcome = null;
    expect(validate("v2/verdict", accepted).ok).toBe(false);
  });

  it("make the decision agree with its checks and evidence", () => {
    const v = clone(d.verdict);
    const first = v.checks[0];
    if (!first) throw new Error("sample verdict has checks");
    first.result = "UNKNOWN";
    expect(verdictV2SemanticIssues(v).map((i) => i.message)).toContain(
      "ACCEPT requires every check to pass",
    );
    expect(verdictV2SemanticIssues(d.verdict, ["other.json"]).length).toBeGreaterThan(0);
    const e = clone(d.evidence);
    e.endedAt = "2026-12-06T11:00:00Z";
    expect(evidenceV2SemanticIssues(e).map((i) => i.path)).toEqual(["/endedAt"]);
  });
});

describe("v2 golden vectors", () => {
  it("are reproduced from the sample documents", async () => {
    expect(JSON.parse(JSON.stringify(await buildVectorsV2()))).toEqual(vectors);
  });

  it("commit to the documents with the v1 formula", () => {
    expect(vectors.documents.profileVersion.profileVersionHash).toBe(profileVersionHash(d.profile));
    expect(vectors.documents.agreement.termsHash).toBe(termsHash(d.agreement));
    expect(vectors.documents.evidenceManifest.evidenceHash).toBe(evidenceHash(d.evidence));
    expect(vectors.documents.verdictRecord.reasonHash).toBe(reasonHash(d.verdict));
    expect(vectors.separation.v1TwinTermsHash).not.toBe(vectors.separation.v2TermsHash);
  });
});

describe("error codes", () => {
  it("map every v2-only code to a frozen v1 code for /v1 responses", () => {
    for (const code of Object.keys(ERROR_CODES_V2) as (keyof typeof ERROR_CODES_V2)[]) {
      expect(Object.keys(ERROR_CODES)).toContain(v1ErrorCode(code));
    }
    expect(v1ErrorCode("BUDGET_EXCEEDED")).toBe("BUDGET_EXCEEDED");
  });

  it("are all listed in the v2 error schema", () => {
    for (const code of [...Object.keys(ERROR_CODES), ...Object.keys(ERROR_CODES_V2)]) {
      const body = new FedoraError(code as keyof typeof ERROR_CODES, "x").toErrorObject("req_1");
      expect(validate("v2/error", body).ok).toBe(true);
    }
  });
});
