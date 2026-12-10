import { type Chain, defineChain } from "viem";

/**
 * QDay Aevum Testnet (PRD §11). The values were checked against a live RPC on 2026-12-03; see
 * docs/chain-preflight-report.md. Treat changes as an ADR-005 event.
 */
/** viem's Chain with the explorer required (an explicit type keeps published declarations portable). */
export type AevumChain = Chain & { blockExplorers: NonNullable<Chain["blockExplorers"]> };

export const qdayAevumTestnet: AevumChain = defineChain({
  id: 44005,
  name: "QDay Aevum Testnet",
  nativeCurrency: { name: "Test QDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc-test.qday.info"] } },
  blockExplorers: { default: { name: "QDay Explorer", url: "https://explorer-test.qday.info" } },
  testnet: true,
});

export const TUSD8 = {
  address: "0x456569838f1d43009A91ebA4263147Afd7233483",
  symbol: "tUSD8",
  decimals: 6,
} as const;

/** Measured network behavior. These are inputs to ADR-005, not guarantees. */
export const AEVUM_OBSERVED = {
  /** cdk-erigon (Polygon CDK, validium). */
  client: "cdk-erigon",
  /** Compile contracts for Shanghai: PUSH0 is supported; TSTORE, MCOPY and BLOBHASH are rejected. */
  evmVersion: "shanghai",
  approxBlockTimeSeconds: 1,
  /** eth_getLogs is limited to a 1000-block range; the indexer must page. */
  maxLogBlockRange: 1000,
  /** The "finalized" tag lagged the head by ~5,350 blocks (~90 min) at measurement time. */
  finalizedLagBlocksObserved: 5351,
  /** tUSD8 is behind an upgradeable proxy, so its behavior may change; escrow checks balance deltas. */
  tokenIsUpgradeableProxy: true,
} as const;

export function explorerTxUrl(txHash: `0x${string}`): string {
  return `${qdayAevumTestnet.blockExplorers.default.url}/tx/${txHash}`;
}

export function explorerAddressUrl(address: `0x${string}`): string {
  return `${qdayAevumTestnet.blockExplorers.default.url}/address/${address}`;
}
