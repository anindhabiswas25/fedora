import { canonicalBytes, type Hex32, type Sha256Label, sha256Label } from "@fedora/domain";
import { inputHashOf } from "@fedora/plugin-sdk";
import {
  type ExecutionMetadata,
  METADATA_FILE,
  type Observation,
  RESULTS_FILE,
  type ResultsDocument,
  type Suite,
  suiteHash,
} from "@fedora/profiles";
import { evidenceHash, termsHash } from "@fedora/qday";
import type { AgreementV2, EvidenceFileV2, EvidenceManifestV2 } from "@fedora/schemas";
import type { Hex } from "viem";

/**
 * The api-replay-v1 evidence bundle for a v2 agreement: the same results.json and manifest.json files as v1,
 * listed in a v2 evidence manifest that pins the profile version and the input hash.
 */
export function buildEvidenceV2(input: {
  agreement: AgreementV2;
  suite: Suite;
  attemptId: string;
  observations: Observation[];
  observedRevision: Sha256Label | null;
  startedAt: string;
  endedAt: string;
  runner: { name: string; version: string };
  commitmentSalt: Hex32;
}): { files: Record<string, Uint8Array>; manifest: EvidenceManifestV2; evidenceHash: Hex } {
  const a = input.agreement;
  const results: ResultsDocument = {
    type: "fedora.api-replay-results",
    schemaVersion: "1.0",
    profile: "api-replay-v1",
    jobId: a.jobId,
    attemptId: input.attemptId,
    suiteId: input.suite.suiteId,
    suiteHash: suiteHash(input.suite),
    observedRevision: input.observedRevision,
    observations: input.observations,
  };
  const metadata: ExecutionMetadata = {
    type: "fedora.execution-metadata",
    schemaVersion: "1.0",
    runner: input.runner,
    attemptId: input.attemptId,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    note: "timestamps and durations are claimed by the worker, not independently observed",
  };
  const files: Record<string, Uint8Array> = {
    [RESULTS_FILE]: canonicalBytes(results),
    [METADATA_FILE]: canonicalBytes(metadata),
  };
  const count = (o: Observation["outcome"]) =>
    input.observations.filter((x) => x.outcome === o).length;
  const manifest: EvidenceManifestV2 = {
    type: "fedora.evidence-manifest",
    schemaVersion: "2.0",
    jobId: a.jobId,
    termsHash: termsHash(a) as Hex32,
    serviceVersionHash: a.serviceVersionHash,
    profile: a.profile,
    attemptId: input.attemptId,
    inputHash: inputHashOf(a.input),
    outputHash: sha256Label(files[RESULTS_FILE] as Uint8Array),
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    runtimeDeclared: `${input.runner.name}/${input.runner.version}`,
    files: Object.entries(files).map(
      ([name, bytes]): EvidenceFileV2 => ({
        name,
        sha256: sha256Label(bytes),
        bytes: bytes.length,
        mediaType: "application/json",
      }),
    ),
    summary: {
      executed: input.observations.length,
      passed: count("PASS"),
      failed: count("FAIL"),
      errors: count("ERROR"),
    },
    commitmentSalt: input.commitmentSalt,
  };
  return { files, manifest, evidenceHash: evidenceHash(manifest) };
}

/** Replaces one file's bytes and its manifest entry (used to build malformed gold cases). */
export function withFile(
  bundle: { files: Record<string, Uint8Array>; manifest: EvidenceManifestV2 },
  name: string,
  bytes: Uint8Array,
) {
  const manifest: EvidenceManifestV2 = {
    ...bundle.manifest,
    files: bundle.manifest.files.map((f) =>
      f.name === name ? { ...f, sha256: sha256Label(bytes), bytes: bytes.length } : f,
    ),
  };
  return {
    files: { ...bundle.files, [name]: bytes },
    manifest,
    evidenceHash: evidenceHash(manifest),
  };
}
