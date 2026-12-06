import { API_REPLAY_V1, apiReplayPlugin } from "@fedora/category-software-api";
import { evaluateWithProfile, profileRefOf } from "@fedora/plugin-sdk";
import { recoverTypedDataSigner, verdictTypedData } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { sampleDocuments } from "@fedora/test-fixtures";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { dispatch } from "../src/dispatch.ts";
import {
  type AgentPassportV2,
  passportV2Issues,
  signPassportV2,
  verifyPassportV2,
} from "../src/qualification/passport-v2.ts";
import { signVerdictV2 } from "../src/signer.ts";

const EVALUATOR_KEY = `0x${"4c".repeat(32)}` as const;
const evaluator = privateKeyToAccount(EVALUATOR_KEY).address;
const ESCROW = "0x00000000000000000000000000000000000e5c20" as const;

/** The first ACCEPT gold case, re-issued to this test's evaluator key. */
async function acceptedCase() {
  const gold = apiReplayPlugin.goldCases().find((c) => c.id === "honest-healthy")!;
  const req = await gold.build();
  const agreement = { ...(req.agreement as AgreementV2), evaluator };
  const { termsHash } = await import("@fedora/qday");
  const onChain = { ...req.onChain, termsHash: termsHash(agreement) };
  // The evidence manifest commits to termsHash, so rebuild it for the re-issued agreement.
  const { buildEvidenceV2 } = await import("@fedora/category-software-api");
  const { API_HEALTHY_V1, RESULTS_FILE } = await import("@fedora/profiles");
  const results = JSON.parse(Buffer.from(req.files[RESULTS_FILE]!).toString("utf8"));
  const bundle = buildEvidenceV2({
    agreement,
    suite: API_HEALTHY_V1,
    attemptId: "attempt_signer",
    observations: results.observations,
    observedRevision: results.observedRevision,
    startedAt: "2027-01-15T08:00:00Z",
    endedAt: "2027-01-15T08:00:05Z",
    runner: { name: "gold-runner", version: "1.0.0" },
    commitmentSalt: `0x${"77".repeat(32)}`,
  });
  const r = await evaluateWithProfile(apiReplayPlugin, {
    ...req,
    agreement,
    manifest: bundle.manifest,
    files: bundle.files,
    onChain: { ...onChain, evidenceHash: bundle.evidenceHash },
  });
  return { agreement, record: r.record, evidenceHash: bundle.evidenceHash, now: req.now };
}

describe("evaluator dispatch by profile (ADR-010 §5)", () => {
  it("sends v1 agreements to the unchanged v1 evaluator and v2 ones to the exact plugin", () => {
    const v1 = sampleDocuments().agreement;
    expect(dispatch(v1)).toEqual({ kind: "v1", profile: "api-replay-v1" });
    expect(dispatch({ ...v1, evaluationProfile: "browser-replay-v1" }).kind).toBe("refused");
    const v2 = { profile: profileRefOf(API_REPLAY_V1), schemaVersion: "2.0" } as AgreementV2;
    expect(dispatch(v2)).toEqual({ kind: "v2", plugin: apiReplayPlugin });
    expect(dispatch({ ...v2, profile: { ...v2.profile, version: "1.0.1" } })).toMatchObject({
      kind: "refused",
      code: "PROFILE_NOT_ENABLED",
    });
  });
});

describe("v2 verdict signing stays outside the plugin (ADR-010 §6)", () => {
  it("signs an ACCEPT that the host can tie to the agreement and the chain", async () => {
    const c = await acceptedCase();
    expect(c.record.deliveryDecision).toBe("ACCEPT");
    const s = await signVerdictV2({
      record: c.record,
      agreement: c.agreement,
      onChainEvidenceHash: c.evidenceHash,
      now: c.now,
      chainId: 31337,
      escrow: ESCROW,
      privateKey: EVALUATOR_KEY,
    });
    expect(s.message.decision).toBe(1);
    const typed = verdictTypedData(31337, ESCROW, s.message);
    expect(await recoverTypedDataSigner(typed, s.signature)).toBe(evaluator);
  });

  it("refuses records a faulty plugin or host could get wrong", async () => {
    const c = await acceptedCase();
    const base = {
      record: c.record,
      agreement: c.agreement,
      onChainEvidenceHash: c.evidenceHash,
      now: c.now,
      chainId: 31337,
      escrow: ESCROW,
      privateKey: EVALUATOR_KEY,
    };
    const cases: [string, Partial<typeof base>, RegExp][] = [
      ["other evidence", { onChainEvidenceHash: `0x${"01".repeat(32)}` }, /on-chain evidence/],
      ["other evaluator", { privateKey: `0x${"5d".repeat(32)}` }, /evaluator/],
      ["expired", { now: c.record.validUntil }, /review window/],
      [
        "other profile",
        { record: { ...c.record, profile: { ...c.record.profile, version: "2.0.0" } } },
        /profile version/,
      ],
      ["other job", { record: { ...c.record, jobId: `0x${"02".repeat(32)}` } }, /another job/],
      [
        "incoherent",
        { record: { ...c.record, checks: [{ ...c.record.checks[0]!, result: "FAIL" }] } },
        /pass/,
      ],
      [
        "inconclusive",
        {
          record: {
            ...c.record,
            deliveryDecision: "INCONCLUSIVE",
            reasonCode: "ENVIRONMENT_DRIFT",
            subjectOutcome: null,
            checks: [{ ...c.record.checks[0]!, result: "UNKNOWN" }],
          },
        },
        /never signed/,
      ],
    ];
    for (const [label, over, why] of cases) {
      await expect(signVerdictV2({ ...base, ...over } as typeof base), label).rejects.toThrow(why);
    }
  });
});

describe("generic passports (TR-01)", () => {
  const assessorKey = `0x${"6e".repeat(32)}` as const;
  const passport: AgentPassportV2 = {
    type: "fedora.agent-passport",
    schemaVersion: "2.0",
    subject: {
      provider: "0x000000000000000000000000000000000000aaaa",
      serviceVersionId: "sv_x",
      serviceVersionHash: `0x${"ab".repeat(32)}`,
    },
    categoryId: "software.api",
    profile: profileRefOf(API_REPLAY_V1),
    selfDeclared: { runtimeTier: "external", modelConfig: null },
    observed: {
      goldSetHash: API_REPLAY_V1.qualification.goldSetHash,
      cases: 12,
      repeats: 2,
      trials: 24,
      validDeliveries: 24,
      qualificationReportHash: `0x${"cd".repeat(32)}`,
      window: { startedAt: "2027-01-01T00:00:00Z", endedAt: "2027-01-01T01:00:00Z" },
    },
    scope: { riskTier: "low", dataClassMax: "public", production: false },
    limitations: ["Scope is the gold set of this profile version only."],
    assessor: {
      address: privateKeyToAccount(assessorKey).address,
      organization: "Fedora",
      conflict: "none",
    },
    issuedAt: 1_800_000_000,
    expiresAt: 1_800_000_000 + 30 * 86400,
  };

  it("signs, verifies, and expires", async () => {
    const s = await signPassportV2(passport, assessorKey);
    expect(await verifyPassportV2(s, passport.issuedAt + 1)).toEqual({ ok: true });
    expect(await verifyPassportV2(s, passport.expiresAt)).toEqual({ ok: false, reason: "EXPIRED" });
    const forged = {
      ...s,
      passport: { ...s.passport, observed: { ...s.passport.observed, validDeliveries: 23 } },
    };
    expect(await verifyPassportV2(forged, passport.issuedAt)).toEqual({
      ok: false,
      reason: "HASH_MISMATCH",
    });
  });

  it("refuses inconsistent counts, restricted scope, no limitations and a foreign key", async () => {
    expect(
      passportV2Issues({ ...passport, observed: { ...passport.observed, trials: 23 } }),
    ).toContain("trials must equal cases × repeats");
    expect(
      passportV2Issues({ ...passport, scope: { ...passport.scope, riskTier: "restricted" } }),
    ).toHaveLength(1);
    expect(passportV2Issues({ ...passport, limitations: [] })).toHaveLength(1);
    await expect(signPassportV2(passport, `0x${"7f".repeat(32)}`)).rejects.toThrow(/assessor/);
  });
});
