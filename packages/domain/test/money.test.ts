import { describe, expect, it } from "vitest";
import {
  formatBaseUnits,
  formatTokenAmount,
  isBaseUnitsString,
  MAX_UINT256,
  parseBaseUnits,
  parseTokenAmount,
  settlementAllocation,
  totalFees,
} from "../src/money.ts";

const fees = { worker: "1600000", evaluator: "250000", platform: "150000" };

describe("money", () => {
  it("accepts only canonical uint256 decimal strings", () => {
    expect(parseBaseUnits("0")).toBe(0n);
    expect(parseBaseUnits("2000000")).toBe(2_000_000n);
    expect(parseBaseUnits(MAX_UINT256.toString())).toBe(MAX_UINT256);
    for (const bad of ["", "-1", "01", "1.0", " 1", "1e6", "0x10", (MAX_UINT256 + 1n).toString()]) {
      expect(() => parseBaseUnits(bad), bad).toThrow(RangeError);
      expect(isBaseUnitsString(bad)).toBe(false);
    }
    expect(() => formatBaseUnits(-1n)).toThrow(RangeError);
  });

  it("converts human tUSD8 amounts without rounding", () => {
    expect(parseTokenAmount("2", 6)).toBe(2_000_000n);
    expect(parseTokenAmount("2.5", 6)).toBe(2_500_000n);
    expect(parseTokenAmount("0.000001", 6)).toBe(1n);
    expect(() => parseTokenAmount("0.0000001", 6)).toThrow(/decimal places/);
    expect(formatTokenAmount(2_500_000n, 6)).toBe("2.5");
    expect(formatTokenAmount(2_000_000n, 6)).toBe("2");
    expect(formatTokenAmount(1n, 6)).toBe("0.000001");
  });

  it("matches the PRD §13 settlement table for 2 tUSD8", () => {
    expect(totalFees(fees)).toBe(2_000_000n);
    expect(settlementAllocation(fees, "ACCEPTED")).toEqual({
      provider: 1_600_000n,
      evaluator: 250_000n,
      platform: 150_000n,
      refund: 0n,
    });
    expect(settlementAllocation(fees, "REJECTED")).toEqual({
      provider: 0n,
      evaluator: 250_000n,
      platform: 0n,
      refund: 1_750_000n,
    });
    expect(settlementAllocation(fees, "EXPIRED")).toEqual({
      provider: 0n,
      evaluator: 0n,
      platform: 0n,
      refund: 2_000_000n,
    });
  });

  it("conserves value on every path (SC-05)", () => {
    for (const path of ["ACCEPTED", "REJECTED", "EXPIRED"] as const) {
      const a = settlementAllocation(fees, path);
      expect(a.provider + a.evaluator + a.platform + a.refund).toBe(2_000_000n);
    }
  });

  it("rejects a zero-value job", () => {
    expect(() => totalFees({ worker: "0", evaluator: "0", platform: "0" })).toThrow(
      /greater than zero/,
    );
  });
});
