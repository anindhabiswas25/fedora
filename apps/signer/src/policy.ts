import {
  fedoraVaultAbi,
  type QuoteMessage,
  type QuoteWire,
  quoteDifferences,
  quoteTypedData,
  recoverTypedDataSigner,
} from "@fedora/qday";
import { type Address, decodeFunctionData, type Hex } from "viem";

/**
 * What the scoped signer will sign (PRD §09 FR-05/SEC-01, §15). It holds only the agent's job-funding key
 * and accepts exactly one call shape: `FedoraVault.fundJob(quote, providerSig)` on the configured vault and
 * chain, with zero native value, for an allowed mandate, a provider-signed and unexpired quote, and (as
 * defence in depth) a total within a local per-job ceiling. Everything else is refused with reasons.
 *
 * The on-chain mandate remains the real limit: even with this key, `fundJob` cannot exceed the mandate's
 * caps, and the agent key cannot withdraw, approve or transfer vault funds.
 */
export interface SignerPolicy {
  chainId: number;
  vault: Address;
  /** Mandates (bytes32 on-chain IDs) this signer may fund under. */
  mandateIds: Hex[];
  /** Optional local ceiling per job in base units, below the on-chain per-job cap. */
  maxTotalBaseUnits?: bigint;
}

export interface FundRequest {
  chainId: number;
  to: Address;
  data: Hex;
  value: string;
  /**
   * Optional binding to what the caller validated (the agent's agreement check): the whole Quote it
   * derived from the agreement (`quoteToWire(quoteFromAgreement(agreement))`). When present, every field
   * of the Quote being funded must equal it: job, terms, parties, token, fees and deadlines. A substituted
   * prepared transaction is refused even if it is otherwise a valid, provider-signed quote under the same
   * mandate.
   */
  expect?: QuoteWire;
}

export type RefusalReason =
  | "MALFORMED_REQUEST"
  | "CHAIN_NOT_ALLOWED"
  | "DESTINATION_NOT_ALLOWED"
  | "NATIVE_VALUE_NOT_ALLOWED"
  | "FUNCTION_NOT_ALLOWED"
  | "QUOTE_VAULT_MISMATCH"
  | "MANDATE_NOT_ALLOWED"
  | "QUOTE_EXPIRED"
  | "LOCAL_CAP_EXCEEDED"
  | "PROVIDER_SIGNATURE_INVALID"
  | "EXPECTED_TERMS_MISMATCH";

export type Decision =
  | { allow: true; quote: QuoteMessage; providerSig: Hex; total: bigint }
  | { allow: false; reasons: RefusalReason[] };

const lower = (a: string) => a.toLowerCase();

/** Pure decision on a funding request; `nowSeconds` is the newer of chain and local time. */
export async function decide(
  policy: SignerPolicy,
  req: FundRequest,
  nowSeconds: number,
): Promise<Decision> {
  if (
    !req ||
    typeof req.data !== "string" ||
    !/^0x[0-9a-fA-F]*$/.test(req.data) ||
    typeof req.to !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(req.to)
  ) {
    return { allow: false, reasons: ["MALFORMED_REQUEST"] };
  }
  const reasons: RefusalReason[] = [];
  if (req.chainId !== policy.chainId) reasons.push("CHAIN_NOT_ALLOWED");
  if (lower(req.to) !== lower(policy.vault)) reasons.push("DESTINATION_NOT_ALLOWED");
  if (req.value !== "0") reasons.push("NATIVE_VALUE_NOT_ALLOWED");

  let decoded: ReturnType<typeof decodeFunctionData<typeof fedoraVaultAbi>>;
  try {
    decoded = decodeFunctionData({ abi: fedoraVaultAbi, data: req.data });
  } catch {
    return { allow: false, reasons: [...reasons, "FUNCTION_NOT_ALLOWED"] };
  }
  if (decoded.functionName !== "fundJob") {
    return { allow: false, reasons: [...reasons, "FUNCTION_NOT_ALLOWED"] };
  }
  const [quote, providerSig] = decoded.args as unknown as [QuoteMessage, Hex];
  if (lower(quote.vault) !== lower(policy.vault)) reasons.push("QUOTE_VAULT_MISMATCH");
  if (!policy.mandateIds.some((m) => lower(m) === lower(quote.mandateId))) {
    reasons.push("MANDATE_NOT_ALLOWED");
  }
  if (quote.quoteExpiry <= BigInt(nowSeconds)) reasons.push("QUOTE_EXPIRED");
  if (req.expect !== undefined) {
    const e = req.expect as unknown;
    if (e === null || typeof e !== "object" || quoteDifferences(quote, e as QuoteWire).length > 0) {
      reasons.push("EXPECTED_TERMS_MISMATCH");
    }
  }
  const total = quote.workerFee + quote.evaluatorFee + quote.platformFee;
  if (policy.maxTotalBaseUnits !== undefined && total > policy.maxTotalBaseUnits) {
    reasons.push("LOCAL_CAP_EXCEEDED");
  }
  try {
    const signer = await recoverTypedDataSigner(quoteTypedData(policy.chainId, quote), providerSig);
    if (lower(signer) !== lower(quote.provider)) reasons.push("PROVIDER_SIGNATURE_INVALID");
  } catch {
    reasons.push("PROVIDER_SIGNATURE_INVALID");
  }
  return reasons.length > 0
    ? { allow: false, reasons }
    : { allow: true, quote, providerSig, total };
}
