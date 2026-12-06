import { canonicalize, type Hex32, sha256Label } from "@fedora/domain";
import { inputHashOf } from "@fedora/plugin-sdk";
import { evidenceHash, termsHash } from "@fedora/qday";
import type { AgreementV2, EvidenceManifestV2 } from "@fedora/schemas";
import type { Hex } from "viem";
import { type ComputeResults, RESULTS_FILE } from "./compute.ts";

export const resultsBytes = (r: ComputeResults) => new TextEncoder().encode(canonicalize(r));

/** Number of numeric outputs, as the evidence summary counts them. */
export function outputsOf(r: ComputeResults): number {
  const res = r.results as Record<string, any>;
  if (res.columns) return Object.keys(res.columns).length * 7;
  return res.groups.reduce((n: number, g: { sums: object }) => n + Object.keys(g.sums).length, 0);
}

export function buildComputeEvidence(input: {
  agreement: AgreementV2;
  files: Record<string, Uint8Array>;
  summary: Record<string, unknown>;
  attemptId: string;
  commitmentSalt: Hex32;
}): { manifest: EvidenceManifestV2; evidenceHash: Hex } {
  const a = input.agreement;
  const out = input.files[RESULTS_FILE];
  const manifest: EvidenceManifestV2 = {
    type: "fedora.evidence-manifest",
    schemaVersion: "2.0",
    jobId: a.jobId,
    termsHash: termsHash(a) as Hex32,
    serviceVersionHash: a.serviceVersionHash,
    profile: a.profile,
    attemptId: input.attemptId,
    inputHash: inputHashOf(a.input),
    ...(out ? { outputHash: sha256Label(out) } : {}),
    startedAt: "2027-01-15T08:00:00Z",
    endedAt: "2027-01-15T08:00:01Z",
    runtimeDeclared: "gold-runner/1.0.0",
    files: Object.keys(input.files)
      .sort()
      .map((name) => ({
        name,
        sha256: sha256Label(input.files[name] as Uint8Array),
        bytes: (input.files[name] as Uint8Array).length,
        mediaType: "application/json" as const,
      })),
    summary: input.summary as EvidenceManifestV2["summary"],
    commitmentSalt: input.commitmentSalt,
  };
  return { manifest, evidenceHash: evidenceHash(manifest) };
}
