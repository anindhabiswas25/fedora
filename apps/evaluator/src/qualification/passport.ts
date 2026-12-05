import { canonicalize, type Hex32, type Sha256Label } from "@fedora/domain";
import { PINNED_SUITES, suiteHash } from "@fedora/profiles";
import { type Address, type Hex, keccak256, recoverMessageAddress, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { QualificationReport } from "./report.ts";

/**
 * Agent Passport (PRD §19, EV-02). A signed, scoped, version-bound, expiring statement of what was
 * OBSERVED about one service version on the gold set, next to what the provider merely DECLARED.
 * Qualification is scope-specific empirical evidence, not a safety certification.
 *
 * Signature: EIP-191 personal_sign over passportHash = keccak256(JCS(passport)) by the assessor key.
 */
export const PASSPORT_VALIDITY_SECONDS = 30 * 24 * 3600; // PRD §19 initial 30-day policy

export interface AgentPassport {
  type: "fedora.agent-passport";
  schemaVersion: "1.0";
  subject: { provider: Address; serviceVersionId: string; serviceVersionHash: Hex32 };
  /** Copied from the service manifest. Not verified by the platform. */
  selfDeclared: {
    runner: { name: string; version: string };
    runtimeTier: string;
    modelConfig: unknown;
  };
  /** Produced by the platform's qualification runs. */
  observed: {
    /**
     * Who ran the worker cases: the platform's in-process reference runner (first-party versions) or the
     * provider's own worker through unfunded qualification trials (third-party versions).
     */
    executedBy: "platform-reference-runner" | "provider-worker";
    profile: "api-replay-v1";
    suites: Sha256Label[];
    environment: { target: "fedora-staging-fixture"; revisions: Sha256Label[] };
    goldCaseSetHash: Sha256Label;
    qualificationReportHash: Hex;
    window: { startedAt: string; endedAt: string };
    counts: QualificationReport["provider"];
    repeated: QualificationReport["repeated"];
  };
  scope: { dataClassMax: "public"; production: false };
  limitations: string[];
  assessor: {
    address: Address;
    organization: string;
    conflict: string;
  };
  issuedAt: number;
  expiresAt: number;
}

export interface SignedPassport {
  passport: AgentPassport;
  passportHash: Hex;
  signature: Hex;
}

export const passportHash = (p: AgentPassport): Hex => keccak256(toBytes(canonicalize(p)));
export const reportHash = (r: QualificationReport): Hex => keccak256(toBytes(canonicalize(r)));

export async function issuePassport(input: {
  report: QualificationReport;
  subject: AgentPassport["subject"];
  selfDeclared: AgentPassport["selfDeclared"];
  revisions: Sha256Label[];
  assessorKey: Hex;
  assessorOrganization: string;
  now: number;
  executedBy?: AgentPassport["observed"]["executedBy"];
}): Promise<SignedPassport> {
  const executedBy = input.executedBy ?? "platform-reference-runner";
  const account = privateKeyToAccount(input.assessorKey);
  const passport: AgentPassport = {
    type: "fedora.agent-passport",
    schemaVersion: "1.0",
    subject: input.subject,
    selfDeclared: input.selfDeclared,
    observed: {
      executedBy,
      profile: "api-replay-v1",
      suites: PINNED_SUITES.map(suiteHash),
      environment: { target: "fedora-staging-fixture", revisions: input.revisions },
      goldCaseSetHash: input.report.goldCaseSetHash,
      qualificationReportHash: reportHash(input.report),
      window: { startedAt: input.report.startedAt, endedAt: input.report.endedAt },
      counts: input.report.provider,
      repeated: input.report.repeated,
    },
    scope: { dataClassMax: "public", production: false },
    limitations: [
      "Synthetic fixture only; behavior on real customer targets is not measured.",
      "Small sample; repeated trials of one case are correlated and are not pooled into a rate.",
      "Gold set is public and fixed in P0; a provider could overfit to it (P1: hidden, rotated cases).",
      "Runtime, model and deployment configuration are self-declared, not attested.",
      ...(executedBy === "provider-worker"
        ? [
            "Worker cases ran on the provider's own infrastructure as unfunded trials; the platform cannot see " +
              "how they were produced, only whether the evidence replays.",
          ]
        : []),
    ],
    assessor: {
      address: account.address,
      organization: input.assessorOrganization,
      conflict: "The platform operates the assessor and also earns the platform fee on jobs.",
    },
    issuedAt: input.now,
    expiresAt: input.now + PASSPORT_VALIDITY_SECONDS,
  };
  const h = passportHash(passport);
  const signature = await account.signMessage({ message: { raw: h } });
  return { passport, passportHash: h, signature };
}

export type PassportCheck =
  | { ok: true }
  | { ok: false; reason: "BAD_SIGNATURE" | "WRONG_ASSESSOR" | "EXPIRED" | "VERSION_MISMATCH" };

/** A consumer verifies signature, assessor, expiry AND that the passport names the exact version used. */
export async function verifyPassport(
  sp: SignedPassport,
  expect: { assessor: Address; serviceVersionHash: Hex32; now: number },
): Promise<PassportCheck> {
  const h = passportHash(sp.passport);
  if (h !== sp.passportHash) return { ok: false, reason: "BAD_SIGNATURE" };
  const signer = await recoverMessageAddress({
    message: { raw: h },
    signature: sp.signature,
  }).catch(() => null);
  if (!signer || signer !== sp.passport.assessor.address)
    return { ok: false, reason: "BAD_SIGNATURE" };
  if (signer.toLowerCase() !== expect.assessor.toLowerCase())
    return { ok: false, reason: "WRONG_ASSESSOR" };
  if (expect.now >= sp.passport.expiresAt) return { ok: false, reason: "EXPIRED" };
  if (sp.passport.subject.serviceVersionHash !== expect.serviceVersionHash)
    return { ok: false, reason: "VERSION_MISMATCH" };
  return { ok: true };
}
