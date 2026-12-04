import { randomSalt } from "@fedora/domain";
import { API_HEALTHY_V1, API_SUITE_V1, buildEvidence } from "@fedora/profiles";
import { executeJob, RUNNER } from "@fedora/reference-api";
import { validate } from "@fedora/schemas";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  evaluate,
  GOLD_CASES,
  type GoldCase,
  goldCaseSetHash,
  issuePassport,
  PASSPORT_VALIDITY_SECONDS,
  type QualificationReport,
  qualificationAgreement,
  runQualification,
  signVerdict,
  verifyPassport,
} from "../src/index.ts";

describe("gold set (PRD §19 requirements)", () => {
  it("has ≥12 distinct cases covering every required category, with selected cases repeated ≥3 times", () => {
    const ids = GOLD_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(12);
    const categories = new Set(GOLD_CASES.map((c) => c.category));
    for (const required of [
      "valid",
      "defective",
      "invalid-input",
      "timeout",
      "denied-scope",
    ] as const) {
      expect(categories).toContain(required);
    }
    expect(GOLD_CASES.filter((c) => c.repeat >= 3).length).toBeGreaterThanOrEqual(3);
    for (const d of ["ACCEPT", "REJECT", "INCONCLUSIVE"]) {
      expect(
        GOLD_CASES.some((c) => c.expected.kind === "verdict" && c.expected.decision === d),
      ).toBe(true);
    }
  });

  it("the label hash changes if any label changes", () => {
    const altered = GOLD_CASES.map((c, i) =>
      i === 0
        ? {
            ...c,
            expected: {
              kind: "verdict",
              decision: "REJECT",
              reason: "REPLAY_MISMATCH",
            } as GoldCase["expected"],
          }
        : c,
    );
    expect(goldCaseSetHash(altered)).not.toBe(goldCaseSetHash());
  });
});

let report: QualificationReport;

describe("T-EV04: evaluator calibration on gold cases", () => {
  it("runs every case and reports a confusion matrix with raw counts", async () => {
    report = await runQualification();
    const failures = report.cases
      .filter((c) => !c.allTrialsCorrect)
      .map((c) => ({ id: c.id, trials: c.trials }));
    expect(failures).toEqual([]);
    const m = report.evaluator.confusion;
    expect(m.ACCEPT.REJECT + m.ACCEPT.INCONCLUSIVE).toBe(0);
    expect(m.REJECT.ACCEPT + m.REJECT.INCONCLUSIVE).toBe(0);
    expect(m.INCONCLUSIVE.ACCEPT + m.INCONCLUSIVE.REJECT).toBe(0);
    expect(report.evaluator.falseAccept).toBe(0);
    expect(report.evaluator.falseReject).toBe(0);
    const trials = GOLD_CASES.filter((c) => c.expected.kind === "verdict").reduce(
      (n, c) => n + c.repeat,
      0,
    );
    expect(report.evaluator.evaluated).toBe(trials);
    expect(report.evaluator.abstentions).toBe(m.INCONCLUSIVE.INCONCLUSIVE);
    expect(report.cases.every((c) => c.reproducible)).toBe(true);
    expect(report.repeated.every((r) => r.k >= 3 && r.allSucceeded)).toBe(true);
    // Raw counts only: nothing in the report is a ratio.
    expect(JSON.stringify(report)).not.toMatch(/"(rate|ratio|percent|score)"/i);
    // The provider metrics come from its own honest runs.
    expect(report.provider.defectsDetected).toBe(report.provider.knownDefects);
    expect(report.provider.knownDefects).toBeGreaterThan(0);
    expect(report.provider.validDeliveries).toBe(report.provider.eligibleAttempts);
    expect(report.provider.correctRefusals).toBe(report.provider.refusalCases);
    expect(report.provider.cost).toBeNull();
  }, 180_000);

  it("is not hardwired: a rubber-stamp evaluator that trusts the worker shows up as a false accept", async () => {
    // Same fabricated-pass delivery, but "replay" returns whatever the worker claimed.
    const rubberStamp: GoldCase = {
      id: "rubber-stamp",
      category: "invalid-delivery",
      actor: "adversary",
      description: "control: an evaluator without independent replay",
      expected: { kind: "verdict", decision: "REJECT", reason: "REPLAY_MISMATCH" },
      repeat: 1,
      run: async (ctx) => {
        const a = qualificationAgreement(API_SUITE_V1, ctx.fixture.revision, ctx.now);
        const res = await executeJob({
          agreement: a,
          baseUrl: ctx.fixture.baseUrl,
          allowPrivate: true,
        });
        if (res.kind !== "delivered") throw new Error("refused");
        const lies = res.bundle.results.observations.map((o) => ({
          ...o,
          outcome: "PASS" as const,
        }));
        const forged = buildEvidence({
          agreement: a,
          suite: API_SUITE_V1,
          attemptId: "attempt_x",
          observations: lies,
          observedRevision: a.revision,
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          runner: RUNNER,
          commitmentSalt: randomSalt(),
        });
        const e = await evaluate({
          agreement: a,
          onChain: {
            status: "SUBMITTED",
            evidenceHash: forged.evidenceHash,
            termsHash: forged.manifest.termsHash,
          },
          manifest: forged.manifest,
          files: forged.files,
          target: { revision: async () => a.revision, run: async () => lies },
          now: ctx.now,
        });
        return {
          actual: {
            kind: "verdict",
            decision: e.decision,
            reason: e.record.reasonCode,
            subject: e.record.subjectOutcome,
          },
          delivered: null,
          evaluation: e,
          latencyMs: 0,
        };
      },
    };
    const r = await runQualification({ cases: [rubberStamp] });
    expect(r.evaluator.falseAccept).toBe(1);
    expect(r.evaluator.confusion.REJECT.ACCEPT).toBe(1);
    expect(r.cases[0]?.allTrialsCorrect).toBe(false);
  }, 30_000);
});

describe("verdict signing", () => {
  it("signs ACCEPT and REJECT, never INCONCLUSIVE, and every record is schema-valid", async () => {
    const pk = generatePrivateKey();
    const escrow = "0x00000000000000000000000000000000000000e5";
    const verdicts = report.cases
      .flatMap((c) => c.trials)
      .filter((t) => t.actual.kind === "verdict");
    expect(verdicts.length).toBeGreaterThan(0);
    const a = qualificationAgreement(
      API_HEALTHY_V1,
      ("sha256:" + "0".repeat(64)) as never,
      1_800_000_000,
    );
    const base = {
      type: "fedora.verdict" as const,
      schemaVersion: "1.0" as const,
      jobId: a.jobId,
      termsHash: a.mandateId,
      evidenceHash: a.commitmentSalt,
      profile: "api-replay-v1" as const,
      checks: [{ check: "integrity" as const, result: "pass" as const }],
      evaluatedAt: new Date().toISOString(),
      validUntil: 1_800_000_300,
    };
    const accept = {
      ...base,
      decision: "ACCEPT" as const,
      subjectOutcome: "DEFECT_FOUND" as const,
      reasonCode: "DELIVERED" as const,
    };
    expect(validate("verdict", accept).ok).toBe(true);
    const signed = await signVerdict({ record: accept, chainId: 31337, escrow, privateKey: pk });
    expect(signed.signer).toBe(privateKeyToAccount(pk).address);
    expect(signed.message.decision).toBe(1);
    const inconclusive = {
      ...base,
      decision: "INCONCLUSIVE" as const,
      subjectOutcome: "NOT_ASSESSED" as const,
      reasonCode: "ENVIRONMENT_DRIFT" as const,
    };
    await expect(
      signVerdict({ record: inconclusive, chainId: 31337, escrow, privateKey: pk }),
    ).rejects.toThrow();
  });
});

describe("Agent Passport", () => {
  it("is signed, version-bound, expiring, and separates declared from observed claims", async () => {
    const assessorKey = generatePrivateKey();
    const assessor = privateKeyToAccount(assessorKey).address;
    const svh = qualificationAgreement(
      API_HEALTHY_V1,
      ("sha256:" + "0".repeat(64)) as never,
      0,
    ).serviceVersionHash;
    const now = 1_800_000_000;
    const sp = await issuePassport({
      report,
      subject: {
        provider: "0x00000000000000000000000000000000000000a3",
        serviceVersionId: "sv_test",
        serviceVersionHash: svh,
      },
      selfDeclared: { runner: RUNNER, runtimeTier: "first-party", modelConfig: null },
      revisions: [report.goldCaseSetHash],
      assessorKey,
      assessorOrganization: "Fedora platform (first-party assessor)",
      now,
    });
    expect(sp.passport.expiresAt - sp.passport.issuedAt).toBe(PASSPORT_VALIDITY_SECONDS);
    expect(sp.passport.observed.counts).toEqual(report.provider);
    expect(sp.passport.selfDeclared.runner).toEqual(RUNNER);
    expect(sp.passport.assessor.conflict).toMatch(/platform/);
    expect(await verifyPassport(sp, { assessor, serviceVersionHash: svh, now })).toEqual({
      ok: true,
    });
    expect(
      await verifyPassport(sp, { assessor, serviceVersionHash: svh, now: sp.passport.expiresAt }),
    ).toEqual({
      ok: false,
      reason: "EXPIRED",
    });
    expect(await verifyPassport(sp, { assessor, serviceVersionHash: a0(), now })).toEqual({
      ok: false,
      reason: "VERSION_MISMATCH",
    });
    const other = privateKeyToAccount(generatePrivateKey()).address;
    expect(await verifyPassport(sp, { assessor: other, serviceVersionHash: svh, now })).toEqual({
      ok: false,
      reason: "WRONG_ASSESSOR",
    });
    const inflated = {
      ...sp,
      passport: {
        ...sp.passport,
        observed: {
          ...sp.passport.observed,
          counts: { ...sp.passport.observed.counts, validDeliveries: 999 },
        },
      },
    };
    expect(await verifyPassport(inflated, { assessor, serviceVersionHash: svh, now })).toEqual({
      ok: false,
      reason: "BAD_SIGNATURE",
    });
  });
});

const a0 = () => `0x${"ab".repeat(32)}` as `0x${string}`;
