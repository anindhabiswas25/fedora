import { parseBaseUnits, VerdictDecision } from "@fedora/domain";
import type { AnyAgreement } from "@fedora/schemas";
import {
  type Address,
  type Hex,
  hashDomain,
  hashStruct,
  hashTypedData,
  parseSignature,
  recoverTypedDataAddress,
} from "viem";
import { termsHash } from "./commitments.ts";

/**
 * EIP-712 messages (PRD §08). The type strings are FROZEN by the golden vectors in
 * packages/test-fixtures/typed-data-vectors. Changing a field means bumping the domain version.
 *
 * Domain: name "Fedora", version "1", chainId, verifyingContract.
 *   Quote    -> verifyingContract = the customer's FedoraVault (it verifies the quote at funding)
 *   Verdict  -> verifyingContract = JobEscrow
 *   Delivery -> verifyingContract = JobEscrow
 */
export const FEDORA_DOMAIN_NAME = "Fedora";
export const FEDORA_DOMAIN_VERSION = "1";

export const fedoraTypes = {
  Quote: [
    { name: "jobId", type: "bytes32" },
    { name: "vault", type: "address" },
    { name: "mandateId", type: "bytes32" },
    { name: "provider", type: "address" },
    { name: "evaluator", type: "address" },
    { name: "platform", type: "address" },
    { name: "token", type: "address" },
    { name: "serviceVersionHash", type: "bytes32" },
    { name: "termsHash", type: "bytes32" },
    { name: "workerFee", type: "uint256" },
    { name: "evaluatorFee", type: "uint256" },
    { name: "platformFee", type: "uint256" },
    { name: "quoteExpiry", type: "uint64" },
    { name: "deliveryDeadline", type: "uint64" },
    { name: "reviewDeadline", type: "uint64" },
  ],
  Verdict: [
    { name: "jobId", type: "bytes32" },
    { name: "evidenceHash", type: "bytes32" },
    { name: "decision", type: "uint8" },
    { name: "reasonHash", type: "bytes32" },
    { name: "validUntil", type: "uint64" },
  ],
  Delivery: [
    { name: "jobId", type: "bytes32" },
    { name: "termsHash", type: "bytes32" },
    { name: "evidenceHash", type: "bytes32" },
  ],
} as const;

export type QuoteMessage = {
  jobId: Hex;
  vault: Address;
  mandateId: Hex;
  provider: Address;
  evaluator: Address;
  platform: Address;
  token: Address;
  serviceVersionHash: Hex;
  termsHash: Hex;
  workerFee: bigint;
  evaluatorFee: bigint;
  platformFee: bigint;
  quoteExpiry: bigint;
  deliveryDeadline: bigint;
  reviewDeadline: bigint;
};

export type VerdictMessage = {
  jobId: Hex;
  evidenceHash: Hex;
  decision: number;
  reasonHash: Hex;
  validUntil: bigint;
};

export type DeliveryMessage = {
  jobId: Hex;
  termsHash: Hex;
  evidenceHash: Hex;
};

export type FedoraDomain = {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
};

export function fedoraDomain(chainId: number, verifyingContract: Address): FedoraDomain {
  return { name: FEDORA_DOMAIN_NAME, version: FEDORA_DOMAIN_VERSION, chainId, verifyingContract };
}

export function domainSeparator(chainId: number, verifyingContract: Address): Hex {
  return hashDomain({
    domain: { ...fedoraDomain(chainId, verifyingContract), chainId: BigInt(chainId) },
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
    },
  });
}

/**
 * Derives the signed Quote from the agreement, so the on-chain fields (fees, deadlines, parties) cannot
 * drift from the off-chain terms. This is the only supported way to build a Quote.
 */
export function quoteFromAgreement(agreement: AnyAgreement): QuoteMessage {
  return {
    jobId: agreement.jobId,
    vault: agreement.vault,
    mandateId: agreement.mandateId,
    provider: agreement.provider,
    evaluator: agreement.evaluator,
    platform: agreement.platform,
    token: agreement.token,
    serviceVersionHash: agreement.serviceVersionHash,
    termsHash: termsHash(agreement),
    workerFee: parseBaseUnits(agreement.price.worker),
    evaluatorFee: parseBaseUnits(agreement.price.evaluator),
    platformFee: parseBaseUnits(agreement.price.platform),
    quoteExpiry: BigInt(agreement.quoteExpiry),
    deliveryDeadline: BigInt(agreement.deliveryDeadline),
    reviewDeadline: BigInt(agreement.reviewDeadline),
  };
}

/** The Quote's fields, in struct order. */
export const QUOTE_FIELDS = fedoraTypes.Quote.map((f) => f.name) as (keyof QuoteMessage)[];

/** A Quote as JSON: every field a string (integers in decimal). Used to bind a signing request to it. */
export type QuoteWire = Record<keyof QuoteMessage, string>;

export function quoteToWire(q: QuoteMessage): QuoteWire {
  return Object.fromEntries(QUOTE_FIELDS.map((k) => [k, String(q[k])])) as QuoteWire;
}

/** The fields where `actual` differs from `expected` (addresses and hashes compared case-insensitively). */
export function quoteDifferences(
  actual: QuoteMessage,
  expected: QuoteMessage | QuoteWire,
): string[] {
  const out: string[] = [];
  for (const k of QUOTE_FIELDS) {
    const a = actual[k];
    const b = (expected as Record<string, unknown>)[k];
    let same: boolean;
    if (typeof a === "bigint") {
      try {
        same =
          (typeof b === "bigint" || (typeof b === "string" && /^[0-9]+$/.test(b))) &&
          a === BigInt(b);
      } catch {
        same = false;
      }
    } else {
      same = typeof b === "string" && a.toLowerCase() === b.toLowerCase();
    }
    if (!same) out.push(k);
  }
  return out;
}

export function quoteTypedData(chainId: number, quote: QuoteMessage) {
  return {
    domain: fedoraDomain(chainId, quote.vault),
    types: { Quote: fedoraTypes.Quote },
    primaryType: "Quote",
    message: quote,
  } as const;
}

export function verdictTypedData(chainId: number, escrow: Address, verdict: VerdictMessage) {
  if (verdict.decision !== VerdictDecision.ACCEPT && verdict.decision !== VerdictDecision.REJECT) {
    throw new RangeError("on-chain verdict decision must be ACCEPT(1) or REJECT(2)");
  }
  return {
    domain: fedoraDomain(chainId, escrow),
    types: { Verdict: fedoraTypes.Verdict },
    primaryType: "Verdict",
    message: verdict,
  } as const;
}

export function deliveryTypedData(chainId: number, escrow: Address, delivery: DeliveryMessage) {
  return {
    domain: fedoraDomain(chainId, escrow),
    types: { Delivery: fedoraTypes.Delivery },
    primaryType: "Delivery",
    message: delivery,
  } as const;
}

export type FedoraTypedData =
  | ReturnType<typeof quoteTypedData>
  | ReturnType<typeof verdictTypedData>
  | ReturnType<typeof deliveryTypedData>;

export function typedDataDigest(data: FedoraTypedData): Hex {
  return hashTypedData(data as Parameters<typeof hashTypedData>[0]);
}

export function typedDataStructHash(data: FedoraTypedData): Hex {
  return hashStruct({
    data: data.message as unknown as Record<string, unknown>,
    primaryType: data.primaryType,
    types: data.types as unknown as Parameters<typeof hashStruct>[0]["types"],
  });
}

/** secp256k1 n / 2. Signatures with s above this are rejected, matching OpenZeppelin ECDSA. */
const SECP256K1_HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

/** Strict 65-byte, low-s, v ∈ {27, 28} signature check (PRD §08 "canonical signature checks"). */
export function isCanonicalSignature(signature: Hex): boolean {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return false;
  const { s, v } = parseSignature(signature);
  return BigInt(s) <= SECP256K1_HALF_N && (v === 27n || v === 28n);
}

/** Recovers the signer, rejecting non-canonical signatures. Callers compare the result to the expected role. */
export async function recoverTypedDataSigner(
  data: FedoraTypedData,
  signature: Hex,
): Promise<Address> {
  if (!isCanonicalSignature(signature)) throw new Error("non-canonical signature");
  return recoverTypedDataAddress({ ...data, signature } as Parameters<
    typeof recoverTypedDataAddress
  >[0]);
}
