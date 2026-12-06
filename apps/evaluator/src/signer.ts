import { VerdictDecision } from "@fedora/domain";
import {
  reasonHash,
  recoverTypedDataSigner,
  termsHash,
  type VerdictMessage,
  verdictTypedData,
} from "@fedora/qday";
import {
  type AgreementV2,
  type VerdictRecord,
  type VerdictRecordV2,
  validate,
  verdictV2SemanticIssues,
} from "@fedora/schemas";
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

/**
 * Signs a v2 verdict (ADR-010 §6). The plugin that produced the record never sees this key; before signing,
 * the host re-checks what a faulty or compromised plugin could get wrong: the record is a valid v2 verdict
 * whose decision agrees with its checks; it is for this agreement's job, terms and exact profile version; it
 * commits to the on-chain evidence; this key is the agreement's evaluator; and it expires inside the review
 * window. Only ACCEPT and REJECT are signed.
 */
export async function signVerdictV2(input: {
  record: VerdictRecordV2;
  agreement: AgreementV2;
  onChainEvidenceHash: Hex;
  /** Chain time, Unix seconds. */
  now: number;
  chainId: number;
  escrow: Address;
  privateKey: Hex;
}): Promise<SignedVerdict> {
  const { record: r, agreement: a } = input;
  const account = privateKeyToAccount(input.privateKey);
  const refuse = (why: string): never => {
    throw new Error(`verdict not signed: ${why}`);
  };
  const v = validate("v2/verdict", r);
  if (!v.ok) refuse(`invalid record ${JSON.stringify(v.issues)}`);
  const semantic = verdictV2SemanticIssues(r);
  if (semantic.length > 0) refuse(semantic.map((i) => i.message).join("; "));
  const decision = r.deliveryDecision;
  if (decision === "INCONCLUSIVE")
    throw new Error("verdict not signed: INCONCLUSIVE is never signed");
  if (r.jobId !== a.jobId) refuse("record is for another job");
  if (r.termsHash !== termsHash(a)) refuse("record is for other terms");
  if (
    r.profile.id !== a.profile.id ||
    r.profile.version !== a.profile.version ||
    r.profile.hash.toLowerCase() !== a.profile.hash.toLowerCase()
  )
    refuse("record was produced under another profile version");
  if (r.evidenceHash.toLowerCase() !== input.onChainEvidenceHash.toLowerCase())
    refuse("record does not commit to the on-chain evidence");
  if (a.evaluator.toLowerCase() !== account.address.toLowerCase())
    refuse("this key is not the agreement's evaluator");
  if (r.validUntil <= input.now || r.validUntil > a.reviewDeadline)
    refuse("validUntil is outside the review window");

  const rh = reasonHash(r);
  const message: VerdictMessage = {
    jobId: r.jobId,
    evidenceHash: r.evidenceHash,
    decision: VerdictDecision[decision],
    reasonHash: rh,
    validUntil: BigInt(r.validUntil),
  };
  const typed = verdictTypedData(input.chainId, input.escrow, message);
  const signature = await account.signTypedData(
    typed as Parameters<typeof account.signTypedData>[0],
  );
  if ((await recoverTypedDataSigner(typed, signature)) !== account.address)
    throw new Error("verdict signature self-check failed");
  return { message, signature, reasonHash: rh, signer: account.address };
}
