import { canonicalize, type Hex32, type Sha256Label } from "@fedora/domain";
import type { ProfileRef, RiskTier, RuntimeTier } from "@fedora/schemas";
import { type Address, type Hex, keccak256, recoverMessageAddress, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Generic agent passport (PRD v2 §8 TR-01; v1 passport in passport.ts). A signed, scoped, version-bound,
 * expiring statement of what was OBSERVED about one service version on one profile version's gold set,
 * beside what the provider only DECLARED. It is empirical evidence for that scope, not a certification.
 * Signature: EIP-191 personal_sign over passportHash = keccak256(JCS(passport)) by the assessor key, which
 * no plugin ever holds.
 */
export interface AgentPassportV2 {
  type: "fedora.agent-passport";
  schemaVersion: "2.0";
  subject: { provider: Address; serviceVersionId: string; serviceVersionHash: Hex32 };
  categoryId: string;
  profile: ProfileRef;
  selfDeclared: { runtimeTier: RuntimeTier; modelConfig: string | null };
  observed: {
    goldSetHash: Sha256Label;
    cases: number;
    repeats: number;
    trials: number;
    validDeliveries: number;
    qualificationReportHash: Hex;
    window: { startedAt: string; endedAt: string };
  };
  scope: { riskTier: RiskTier; dataClassMax: string; production: false };
  limitations: string[];
  assessor: { address: Address; organization: string; conflict: string };
  issuedAt: number;
  expiresAt: number;
}

export interface SignedPassportV2 {
  passport: AgentPassportV2;
  passportHash: Hex;
  signature: Hex;
}

export const passportV2Hash = (p: AgentPassportV2): Hex => keccak256(toBytes(canonicalize(p)));

/** Problems that make a passport unsignable; empty means it may be issued. */
export function passportV2Issues(p: AgentPassportV2): string[] {
  const issues: string[] = [];
  const o = p.observed;
  if (o.trials !== o.cases * o.repeats) issues.push("trials must equal cases × repeats");
  if (o.validDeliveries > o.trials) issues.push("validDeliveries exceeds trials");
  if (p.expiresAt <= p.issuedAt) issues.push("expires before it is issued");
  if (p.scope.riskTier === "restricted")
    issues.push("restricted work is never qualified (PRD v2 §13)");
  if (p.limitations.length === 0) issues.push("a passport must state its limitations");
  return issues;
}

export async function signPassportV2(
  p: AgentPassportV2,
  assessorKey: Hex,
): Promise<SignedPassportV2> {
  const issues = passportV2Issues(p);
  if (issues.length > 0) throw new Error(`passport not signed: ${issues.join("; ")}`);
  const account = privateKeyToAccount(assessorKey);
  if (account.address.toLowerCase() !== p.assessor.address.toLowerCase())
    throw new Error("passport not signed: the key is not the named assessor");
  const passportHash = passportV2Hash(p);
  const signature = await account.signMessage({ message: { raw: passportHash } });
  return { passport: p, passportHash, signature };
}

/** Verifies a passport offline: integrity, signer and expiry. Says why when it does not hold. */
export async function verifyPassportV2(
  s: SignedPassportV2,
  now: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (passportV2Hash(s.passport) !== s.passportHash) return { ok: false, reason: "HASH_MISMATCH" };
  const signer = await recoverMessageAddress({
    message: { raw: s.passportHash },
    signature: s.signature,
  });
  if (signer.toLowerCase() !== s.passport.assessor.address.toLowerCase())
    return { ok: false, reason: "WRONG_SIGNER" };
  if (now >= s.passport.expiresAt) return { ok: false, reason: "EXPIRED" };
  return { ok: true };
}
