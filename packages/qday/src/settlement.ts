import type { Address, Hex } from "viem";
import { disputeEscrowAbi, jobEscrowAbi } from "./abi.ts";
import { fedoraDomain } from "./typed-data.ts";

/**
 * Settlement adapter registry (plan Step 12; ADR-006). A settlement mode names a deployed contract version
 * and how to read it. A new financial mode is a new entry and a new, separately deployed contract; the
 * existing entries never change.
 */
export interface SettlementAdapter {
  mode: string;
  contract: "JobEscrow" | "DisputeEscrow";
  /** On-chain status names, in enum order. */
  statuses: readonly string[];
  /** Statuses after which nothing can change but claims. */
  final: readonly string[];
  audited: boolean;
  /** Where this version may be used. */
  scope: "testnet-and-production-gated" | "testnet-only";
}

export const SETTLEMENT_ADAPTERS = {
  "fixed-job-v1": {
    mode: "fixed-job-v1",
    contract: "JobEscrow",
    statuses: ["NONE", "FUNDED", "SUBMITTED", "COMPLETED", "REJECTED", "EXPIRED"],
    final: ["COMPLETED", "REJECTED", "EXPIRED"],
    audited: false,
    scope: "testnet-and-production-gated",
    abi: jobEscrowAbi,
  },
  "dispute-v1": {
    mode: "dispute-v1",
    contract: "DisputeEscrow",
    statuses: [
      "NONE",
      "FUNDED",
      "SUBMITTED",
      "DECIDED",
      "DISPUTED",
      "COMPLETED",
      "REJECTED",
      "EXPIRED",
    ],
    final: ["COMPLETED", "REJECTED", "EXPIRED"],
    // UNAUDITED: testnet only until an independent audit (plan decision table, Step 12).
    audited: false,
    scope: "testnet-only",
    abi: disputeEscrowAbi,
  },
} as const satisfies Record<string, SettlementAdapter & { abi: unknown }>;

export type SettlementMode = keyof typeof SETTLEMENT_ADAPTERS;

/** The arbitrator's decision on a disputed job (DisputeEscrow `Resolution`). */
export interface ResolutionMessage {
  jobId: Hex;
  evidenceHash: Hex;
  decision: 1 | 2;
  reasonHash: Hex;
  validUntil: bigint;
}

export const resolutionTypes = {
  Resolution: [
    { name: "jobId", type: "bytes32" },
    { name: "evidenceHash", type: "bytes32" },
    { name: "decision", type: "uint8" },
    { name: "reasonHash", type: "bytes32" },
    { name: "validUntil", type: "uint64" },
  ],
} as const;

export function resolutionTypedData(chainId: number, escrow: Address, r: ResolutionMessage) {
  if (r.decision !== 1 && r.decision !== 2)
    throw new RangeError("a resolution decision must be ACCEPT(1) or REJECT(2)");
  return {
    domain: fedoraDomain(chainId, escrow),
    types: resolutionTypes,
    primaryType: "Resolution",
    message: r,
  } as const;
}
