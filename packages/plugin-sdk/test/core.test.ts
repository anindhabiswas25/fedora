import { canonicalBytes, type Hex32, sha256Label } from "@fedora/domain";
import { evidenceHash, termsHash } from "@fedora/qday";
import { type AgreementV2, type EvidenceManifestV2, schemaRefOf } from "@fedora/schemas";
import { sampleDocumentsV2 } from "@fedora/test-fixtures";
import { describe, expect, it } from "vitest";
import {
  type EvaluationRequest,
  evaluateWithProfile,
  goldSetHashOf,
  inputHashOf,
  type ProfilePlugin,
  type VerifyOutcome,
} from "../src/index.ts";

/** A minimal plugin over the v2 vector category: the output must contain the sum of the input rows. */
const docs = sampleDocumentsV2();
const SCHEMAS = {
  input: { type: "object", required: ["rows"], properties: { rows: { type: "integer" } } },
  acceptance: { type: "object", properties: { tolerance: { type: "integer" } } },
  output: { type: "object", required: ["total"], properties: { total: { type: "integer" } } },
  evidence: { type: "object", required: ["rowsIn", "rowsOut"] },
  subjectOutcome: { type: "object", required: ["result"] },
};
const descriptor = { ...docs.profile };
for (const k of Object.keys(SCHEMAS) as (keyof typeof SCHEMAS)[])
  expect(schemaRefOf(SCHEMAS[k])).toBe(descriptor.schemas[k]);

function plugin(verify: ProfilePlugin<null>["verify"]): ProfilePlugin<null> {
  return { descriptor, schemas: SCHEMAS, verify, goldCases: () => [] };
}

const honest: ProfilePlugin<null>["verify"] = async (ctx) => {
  const out = JSON.parse(Buffer.from(ctx.files.get("output.json") ?? []).toString("utf8"));
  const ok = out.total === 42;
  return ok
    ? {
        decision: "ACCEPT",
        checks: [{ id: "sum", result: "PASS", reasonCode: "OK", evidenceRefs: ["output.json"] }],
        subjectOutcome: { result: "SUM_CORRECT" },
      }
    : {
        decision: "REJECT",
        checks: [
          {
            id: "sum",
            result: "FAIL",
            reasonCode: "OUTPUT_MISMATCH",
            evidenceRefs: ["output.json"],
          },
        ],
        reasonCode: "OUTPUT_MISMATCH",
      };
};

function request(output = { total: 42 }): EvaluationRequest<null> {
  const agreement: AgreementV2 = docs.agreement;
  const bytes = canonicalBytes(output);
  const manifest: EvidenceManifestV2 = {
    ...docs.evidence,
    inputHash: inputHashOf(agreement.input),
    files: [
      {
        name: "output.json",
        sha256: sha256Label(bytes),
        bytes: bytes.length,
        mediaType: "application/json",
      },
    ],
  };
  return {
    agreement,
    onChain: { evidenceHash: evidenceHash(manifest), termsHash: termsHash(agreement) },
    manifest,
    files: { "output.json": bytes },
    environment: null,
    now: agreement.deliveryDeadline,
  };
}

describe("generic evaluation core (plugin SDK)", () => {
  it("accepts a correct delivery and keeps the subject outcome separate", async () => {
    const r = await evaluateWithProfile(plugin(honest), request());
    expect(r.decision).toBe("ACCEPT");
    expect(r.record).toMatchObject({
      schemaVersion: "2.0",
      deliveryDecision: "ACCEPT",
      reasonCode: "DELIVERED",
      subjectOutcome: { result: "SUM_CORRECT" },
      validUntil: request().now + 300,
    });
    expect(r.record.checks.map((c) => c.id)).toEqual([
      "core.integrity",
      "core.scope",
      "core.completeness",
      "sum",
    ]);
  });

  it("rejects a wrong output through the plugin, with a null outcome", async () => {
    const r = await evaluateWithProfile(plugin(honest), request({ total: 41 }));
    expect(r.record).toMatchObject({
      deliveryDecision: "REJECT",
      reasonCode: "OUTPUT_MISMATCH",
      subjectOutcome: null,
    });
  });

  it("abstains when the plugin crashes, times out, is incoherent or returns an invalid outcome", async () => {
    const cases: [string, ProfilePlugin<null>["verify"], string][] = [
      [
        "crash",
        async () => {
          throw new Error("boom");
        },
        "EVALUATOR_UNAVAILABLE",
      ],
      ["timeout", () => new Promise<VerifyOutcome>(() => {}), "EVALUATOR_UNAVAILABLE"],
      [
        "accept with a failed check",
        async () => ({
          decision: "ACCEPT",
          checks: [{ id: "x", result: "FAIL", reasonCode: "X", evidenceRefs: [] }],
          subjectOutcome: { result: "?" },
        }),
        "PROFILE_OUTPUT_INVALID",
      ],
      [
        "reject without a failed check",
        async () => ({
          decision: "REJECT",
          checks: [{ id: "x", result: "PASS", reasonCode: "OK", evidenceRefs: [] }],
          reasonCode: "X_FAILED",
        }),
        "PROFILE_OUTPUT_INVALID",
      ],
      [
        "cites an undelivered file",
        async () => ({
          decision: "ACCEPT",
          checks: [{ id: "x", result: "PASS", reasonCode: "OK", evidenceRefs: ["secret.txt"] }],
          subjectOutcome: { result: "ok" },
        }),
        "PROFILE_OUTPUT_INVALID",
      ],
      [
        "reserved check id",
        async () => ({
          decision: "ACCEPT",
          checks: [{ id: "core.integrity", result: "PASS", reasonCode: "OK", evidenceRefs: [] }],
          subjectOutcome: { result: "ok" },
        }),
        "PROFILE_OUTPUT_INVALID",
      ],
      [
        "outcome off its schema",
        async () => ({
          decision: "ACCEPT",
          checks: [{ id: "x", result: "PASS", reasonCode: "OK", evidenceRefs: [] }],
          subjectOutcome: { nope: 1 },
        }),
        "PROFILE_OUTPUT_INVALID",
      ],
    ];
    for (const [label, verify, reason] of cases) {
      const r = await evaluateWithProfile(plugin(verify), { ...request(), budgetMs: 50 });
      expect(r.decision, label).toBe("INCONCLUSIVE");
      expect(r.record.reasonCode, label).toBe(reason);
      expect(r.record.subjectOutcome, label).toBeNull();
    }
  });

  it("never runs the plugin on evidence that fails integrity, scope or completeness", async () => {
    let called = 0;
    const spy = plugin(async (ctx) => {
      called++;
      return honest(ctx);
    });
    const base = request();
    const wrongInput = structuredClone(base);
    (wrongInput.manifest as EvidenceManifestV2).inputHash = sha256Label("other input");
    wrongInput.onChain.evidenceHash = evidenceHash(wrongInput.manifest as EvidenceManifestV2);
    for (const [req, reason] of [
      [{ ...base, files: { "output.json": canonicalBytes({ total: 43 }) } }, "INTEGRITY_MISMATCH"],
      [
        { ...base, manifest: { ...(base.manifest as object), jobId: `0x${"12".repeat(32)}` } },
        "INTEGRITY_MISMATCH",
      ],
      [wrongInput, "SCOPE_MISMATCH"],
      [{ ...base, files: {} }, "MISSING_REQUIRED_WORK"],
    ] as const) {
      const r = await evaluateWithProfile(spy, req as EvaluationRequest<null>);
      expect(r.record.reasonCode).toBe(reason);
    }
    expect(called).toBe(0);
  });

  it("refuses to evaluate an agreement for another profile version (dispatch error, not a verdict)", async () => {
    const req = request();
    const a = structuredClone(req.agreement) as AgreementV2;
    a.profile = { ...a.profile, hash: `0x${"00".repeat(32)}` as Hex32 };
    await expect(evaluateWithProfile(plugin(honest), { ...req, agreement: a })).rejects.toThrow(
      /dispatch/,
    );
  });

  it("hashes a gold set independently of case order", () => {
    const a = { id: "a", expect: { decision: "ACCEPT" as const, reasonCode: "DELIVERED" } };
    const b = { id: "b", expect: { decision: "REJECT" as const, reasonCode: "X" } };
    expect(goldSetHashOf([a, b])).toBe(goldSetHashOf([b, a]));
  });
});
