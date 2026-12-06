import { canonicalBytes } from "@fedora/domain";
import type {
  AnyAgreement,
  CategoryDefinition,
  EvidenceManifest,
  EvidenceManifestV2,
  ProfileVersionDocument,
  ServiceManifest,
  ServiceManifestV2,
  VerdictRecord,
  VerdictRecordV2,
} from "@fedora/schemas";
import { type Address, encodeAbiParameters, type Hex, keccak256 } from "viem";

/**
 * Commitment rules (PRD §08, §17, ADR-003). Every hashed document carries a distinct `type`
 * discriminator ("fedora.agreement", "fedora.evidence-manifest" and so on). The discriminator is part of
 * the canonical bytes, so the same keccak256(JCS(..)) formula can never produce interchangeable digests
 * across document kinds.
 */
function commit(doc: { type: string }): Hex {
  return keccak256(canonicalBytes(doc));
}

/** serviceVersionHash: the immutable identity of a published provider service version. */
export function serviceVersionHash(manifest: ServiceManifest | ServiceManifestV2): Hex {
  return commit(manifest);
}

/** termsHash: binds every agreement field, including the ones that do not appear in the Quote struct. */
export function termsHash(agreement: AnyAgreement): Hex {
  return commit(agreement);
}

/** evidenceHash: the provider's on-chain evidence commitment. */
export function evidenceHash(manifest: EvidenceManifest | EvidenceManifestV2): Hex {
  return commit(manifest);
}

/** reasonHash: commits the full off-chain verdict record behind an on-chain ACCEPT or REJECT. */
export function reasonHash(record: VerdictRecord | VerdictRecordV2): Hex {
  return commit(record);
}

/**
 * profileVersionHash: the immutable identity of a published evaluation profile version (ADR-010 §5). An
 * agreement names it, and only that exact version may evaluate the job.
 */
export function profileVersionHash(profile: ProfileVersionDocument): Hex {
  return commit(profile);
}

/** Identity of a reviewed category definition (registry integrity; not used on-chain). */
export function categoryHash(category: CategoryDefinition): Hex {
  return commit(category);
}

/**
 * Key for an approved (service version, provider, evaluator) tuple in a vault mandate (PRD §09, §14
 * AllowedChanged). Solidity: keccak256(abi.encode(serviceHash, provider, evaluator)).
 */
export function allowedTupleHash(serviceHash: Hex, provider: Address, evaluator: Address): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }, { type: "address" }],
      [serviceHash, provider, evaluator],
    ),
  );
}
