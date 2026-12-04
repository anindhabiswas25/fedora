import { VerdictDecision } from "@fedora/domain";
import {
  reasonHash,
  recoverTypedDataSigner,
  type VerdictMessage,
  verdictTypedData,
} from "@fedora/qday";
import type { VerdictRecord } from "@fedora/schemas";
import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Signs the on-chain Verdict (PRD §08): jobId, evidenceHash, decision, reasonHash = keccak256(JCS(record)),
 * validUntil. Only ACCEPT and REJECT are signable; INCONCLUSIVE never goes on-chain. The evaluator key is
 * its own (ADR-002) and never shared with any worker.
 */
export interface SignedVerdict {
  message: VerdictMessage;
  signature: Hex;
  reasonHash: Hex;
  signer: Address;
}

export async function signVerdict(input: {
  record: VerdictRecord;
  chainId: number;
  escrow: Address;
  privateKey: Hex;
}): Promise<SignedVerdict> {
  const { record } = input;
  if (record.decision === "INCONCLUSIVE") throw new Error("INCONCLUSIVE verdicts are never signed");
  const account = privateKeyToAccount(input.privateKey);
  const rh = reasonHash(record);
  const message: VerdictMessage = {
    jobId: record.jobId,
    evidenceHash: record.evidenceHash,
    decision: VerdictDecision[record.decision],
    reasonHash: rh,
    validUntil: BigInt(record.validUntil),
  };
  const typed = verdictTypedData(input.chainId, input.escrow, message);
  const signature = await account.signTypedData(
    typed as Parameters<typeof account.signTypedData>[0],
  );
  const recovered = await recoverTypedDataSigner(typed, signature);
  if (recovered !== account.address) throw new Error("verdict signature self-check failed");
  return { message, signature, reasonHash: rh, signer: account.address };
}
