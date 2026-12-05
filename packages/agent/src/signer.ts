import type { QuoteWire } from "@fedora/qday";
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
  /** The Quote the caller validated; a signer that receives it refuses a call funding anything else. */
  expect?: QuoteWire;
}

export type FundResult =
  | { ok: true; txHash: Hex; jobId: Hex; totalBaseUnits: string }
  | { ok: false; reasons: string[]; detail?: string };

export interface FundingSigner {
  fund(transaction: FundRequest): Promise<FundResult>;
}
