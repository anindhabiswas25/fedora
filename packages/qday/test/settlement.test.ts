import { hashTypedData } from "viem";
import { describe, expect, it } from "vitest";
import { disputeEscrowAbi, resolutionTypedData, SETTLEMENT_ADAPTERS } from "../src/index.ts";

/** The same digest is pinned in contracts/test/unit/DisputeEscrow.t.sol (TypeScript and Solidity agree). */
export const RESOLUTION_VECTOR = {
  chainId: 44005,
  escrow: "0x00000000000000000000000000000000000000E5",
  message: {
    jobId: `0x${"11".repeat(32)}`,
    evidenceHash: `0x${"22".repeat(32)}`,
    decision: 1,
    reasonHash: `0x${"33".repeat(32)}`,
    validUntil: 1_800_000_000n,
  },
  digest: "0xa07c788147500fa77a729ad9f5597679a9413032fa044a775e01cbe5e29c4f0a",
} as const;

describe("settlement adapter registry (ADR-006)", () => {
  it("keeps fixed-job-v1 and adds dispute-v1 as an unaudited, testnet-only version", () => {
    expect(Object.keys(SETTLEMENT_ADAPTERS)).toEqual(["fixed-job-v1", "dispute-v1"]);
    expect(SETTLEMENT_ADAPTERS["dispute-v1"]).toMatchObject({
      contract: "DisputeEscrow",
      audited: false,
      scope: "testnet-only",
    });
    // The status names match the contract's enum order.
    const funcs = disputeEscrowAbi.filter((x) => x.type === "function").map((x) => x.name);
    for (const f of ["settle", "dispute", "resolve", "finalize", "expire", "claim"])
      expect(funcs).toContain(f);
  });

  it("Resolution typed data reproduces the pinned digest", () => {
    const v = RESOLUTION_VECTOR;
    expect(hashTypedData(resolutionTypedData(v.chainId, v.escrow, { ...v.message }))).toBe(
      v.digest,
    );
  });

  it("refuses a decision other than ACCEPT or REJECT", () => {
    const v = RESOLUTION_VECTOR;
    expect(() =>
      resolutionTypedData(v.chainId, v.escrow, { ...v.message, decision: 0 as never }),
    ).toThrow(RangeError);
  });
});
