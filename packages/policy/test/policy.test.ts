import { describe, expect, it } from "vitest";
import {
  type Candidate,
  checkEligibility,
  checkFundingAuthority,
  type FundingIntent,
  type MandateState,
  rankCandidates,
  utcDay,
} from "../src/index.ts";

const NOW = 1_800_000_000;

function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    serviceVersionId: "sv_A",
    serviceId: "svc_A",
    serviceVersionHash: `0x${"aa".repeat(32)}`,
    status: "ACTIVE",
    capability: "api_validation",
    evaluationProfile: "api-replay-v1",
    dataClassMax: "public",
    priceBaseUnits: 1_600_000n,
    qualificationExpiresAt: NOW + 3600,
    quality: { validDeliveries: 12, trials: 12 },
    maxConcurrency: 2,
    inFlight: 0,
    ...over,
  };
}

describe("eligibility (PRD §10)", () => {
  it("accepts an active, qualified, in-scope candidate", () => {
    expect(
      checkEligibility(candidate(), {
        now: NOW,
        capability: "api_validation",
        evaluationProfile: "api-replay-v1",
        dataClass: "public",
        extraFees: 400_000n,
        maxTotal: 2_000_000n,
      }),
    ).toEqual({ eligible: true });
  });

  it("reports every failed check, not just the first", () => {
    const r = checkEligibility(
      candidate({ status: "RETIRED", qualificationExpiresAt: NOW, inFlight: 2 }),
      {
        now: NOW,
        capability: "browser_validation",
        evaluationProfile: "browser-replay-v1",
        dataClass: "internal",
        extraFees: 400_001n,
        maxTotal: 2_000_000n,
        approvedServiceHashes: new Set(),
      },
    );
    expect(r).toEqual({
      eligible: false,
      reasons: [
        "SERVICE_NOT_ACTIVE",
        "QUALIFICATION_MISSING_OR_EXPIRED",
        "CAPABILITY_MISMATCH",
        "PROFILE_MISMATCH",
        "DATA_CLASS_EXCEEDS_SERVICE_LIMIT",
        "TUPLE_NOT_APPROVED_BY_MANDATE",
        "AT_CAPACITY",
        "OVER_BUDGET",
      ],
    });
  });

  it("treats qualification expiry as exclusive and an unqualified version as ineligible", () => {
    expect(
      checkEligibility(candidate({ qualificationExpiresAt: NOW + 1 }), { now: NOW }).eligible,
    ).toBe(true);
    expect(
      checkEligibility(candidate({ qualificationExpiresAt: null }), { now: NOW }).eligible,
    ).toBe(false);
  });

  it("budget boundary is inclusive", () => {
    const req = { now: NOW, extraFees: 400_000n, maxTotal: 2_000_000n };
    expect(checkEligibility(candidate(), req).eligible).toBe(true);
    expect(checkEligibility(candidate({ priceBaseUnits: 1_600_001n }), req).eligible).toBe(false);
  });
});

describe("ranking (PRD §10 P0 deterministic sort)", () => {
  it("orders by preference, price, observed quality, then service ID", () => {
    const cheap = candidate({
      serviceVersionId: "sv_1",
      serviceId: "svc_cheap",
      priceBaseUnits: 1n,
    });
    const better = candidate({
      serviceVersionId: "sv_2",
      serviceId: "svc_b",
      quality: { validDeliveries: 12, trials: 12 },
    });
    const worse = candidate({
      serviceVersionId: "sv_3",
      serviceId: "svc_a",
      quality: { validDeliveries: 11, trials: 12 },
    });
    const unmeasured = candidate({ serviceVersionId: "sv_4", serviceId: "svc_0", quality: null });
    const tieA = candidate({ serviceVersionId: "sv_6", serviceId: "svc_x" });
    const tieB = candidate({ serviceVersionId: "sv_5", serviceId: "svc_y" });
    const input = [unmeasured, worse, tieB, better, tieA, cheap];
    expect(rankCandidates(input).map((c) => c.serviceVersionId)).toEqual([
      "sv_1",
      "sv_2",
      "sv_6",
      "sv_5",
      "sv_3",
      "sv_4",
    ]);
    expect(
      rankCandidates(input, { preferredServiceIds: ["svc_0"] }).map((c) => c.serviceVersionId)[0],
    ).toBe("sv_4");
  });

  it("is stable regardless of input order", () => {
    const xs = ["sv_9", "sv_1", "sv_5"].map((id) => candidate({ serviceVersionId: id }));
    const a = rankCandidates(xs).map((c) => c.serviceVersionId);
    const b = rankCandidates([...xs].reverse()).map((c) => c.serviceVersionId);
    expect(a).toEqual(b);
    expect(a).toEqual(["sv_1", "sv_5", "sv_9"]);
  });
});

describe("funding authority mirror (PRD §09)", () => {
  const owner = "0x00000000000000000000000000000000000000aa";
  const agent = "0x00000000000000000000000000000000000000bb";
  const now = BigInt(NOW);
  const mandate: MandateState = {
    exists: true,
    active: true,
    agent,
    validFrom: now - 10n,
    validUntil: now + 86_400n,
    maxJobDuration: 900n,
    totalCap: 10_000_000n,
    dailyCap: 4_000_000n,
    perJobCap: 2_000_000n,
    cumulativeReserved: 0n,
    dailyReserved: 0n,
    vaultOwner: owner,
    vaultAvailable: 5_000_000n,
    tupleApproved: true,
  };
  const intent: FundingIntent = {
    now,
    caller: agent.toUpperCase().replace("0X", "0x"),
    total: 2_000_000n,
    deliveryDeadline: now + 300n,
    reviewDeadline: now + 600n,
  };

  it("allows the PRD example job", () => {
    expect(checkFundingAuthority(mandate, intent)).toEqual([]);
    expect(checkFundingAuthority(mandate, { ...intent, caller: owner })).toEqual([]);
  });

  it("denies at each cap boundary, counting reservations", () => {
    expect(checkFundingAuthority(mandate, { ...intent, total: 2_000_001n })).toContain(
      "PER_JOB_CAP_EXCEEDED",
    );
    expect(checkFundingAuthority({ ...mandate, dailyReserved: 2_000_001n }, intent)).toEqual([
      "DAILY_CAP_EXCEEDED",
    ]);
    expect(checkFundingAuthority({ ...mandate, cumulativeReserved: 8_000_001n }, intent)).toEqual([
      "TOTAL_CAP_EXCEEDED",
    ]);
    expect(checkFundingAuthority({ ...mandate, vaultAvailable: 1_999_999n }, intent)).toEqual([
      "INSUFFICIENT_VAULT_BALANCE",
    ]);
  });

  it("matches the vault's validity window and deadline rules", () => {
    expect(checkFundingAuthority({ ...mandate, validUntil: now }, intent)).toEqual([
      "MANDATE_EXPIRED",
    ]);
    expect(checkFundingAuthority({ ...mandate, validFrom: now }, intent)).toEqual([]);
    expect(checkFundingAuthority({ ...mandate, validFrom: now + 1n }, intent)).toEqual([
      "MANDATE_NOT_YET_VALID",
    ]);
    expect(checkFundingAuthority(mandate, { ...intent, deliveryDeadline: now })).toEqual([
      "DEADLINE_ORDER_INVALID",
    ]);
    expect(checkFundingAuthority(mandate, { ...intent, reviewDeadline: now + 300n })).toEqual([
      "DEADLINE_ORDER_INVALID",
    ]);
    expect(checkFundingAuthority(mandate, { ...intent, reviewDeadline: now + 901n })).toEqual([
      "JOB_DURATION_EXCEEDED",
    ]);
  });

  it("denies strangers, revoked mandates, unapproved tuples and unknown mandates", () => {
    expect(
      checkFundingAuthority(
        { ...mandate, active: false, tupleApproved: false },
        { ...intent, caller: "0x00000000000000000000000000000000000000cc" },
      ),
    ).toEqual(["MANDATE_INACTIVE", "CALLER_NOT_AUTHORIZED", "TUPLE_NOT_APPROVED"]);
    expect(checkFundingAuthority({ ...mandate, exists: false }, intent)).toEqual([
      "MANDATE_NOT_FOUND",
    ]);
  });

  it("uses UTC day buckets", () => {
    expect(utcDay(86_399n)).toBe(0n);
    expect(utcDay(86_400n)).toBe(1n);
  });
});
