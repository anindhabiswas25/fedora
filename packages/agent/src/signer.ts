import type { Address, Hex } from "viem";

/**
 * What the agent needs from a signer: send one prepared funding transaction, or say why not. The agent
 * never holds a key; `@fedora/signer` (apps/signer) implements this over HTTP.
 */
export interface FundRequest {
  chainId: number;
  to: Address;
  data: Hex;
  value: string;
  /** What the caller validated; a signer that receives it refuses any other job or terms. */
  expect?: { jobId: Hex; termsHash: Hex };
}

export type FundResult =
  | { ok: true; txHash: Hex; jobId: Hex; totalBaseUnits: string }
  | { ok: false; reasons: string[]; detail?: string };

export interface FundingSigner {
  fund(transaction: FundRequest): Promise<FundResult>;
}
