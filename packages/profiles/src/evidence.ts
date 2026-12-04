import { canonicalBytes, type Hex32, type Sha256Label, sha256Label } from "@fedora/domain";
import { evidenceHash, termsHash } from "@fedora/qday";
import type { Agreement, EvidenceFile, EvidenceManifest } from "@fedora/schemas";
import type { Hex } from "viem";
import { type Observation, subjectOutcome } from "./runner.ts";
import type { Suite } from "./suite.ts";
import { suiteHash } from "./suite.ts";

/**
 * Evidence bundle for api-replay-v1 (PRD §17, ADR-003):
 *   results.json   observations for every test (machine-readable results)
 *   manifest.json  execution metadata (runner, attempt, claimed timing)
 * The evidence manifest lists both files with SHA-256 of their exact bytes; its keccak256(JCS(..)) is
 * the on-chain evidenceHash. Both files are written as canonical JSON so re-serializing cannot change
 * their hashes.
 */
export interface ResultsDocument {
  type: "fedora.api-replay-results";
  schemaVersion: "1.0";
  profile: "api-replay-v1";
  jobId: Hex32;
  attemptId: string;
  suiteId: string;
  suiteHash: Sha256Label;
  /** Revision the worker read from the target before running; a claim, verified by replay. */
  observedRevision: Sha256Label | null;
  observations: Observation[];
}

export interface ExecutionMetadata {
  type: "fedora.execution-metadata";
  schemaVersion: "1.0";
  runner: { name: string; version: string };
  attemptId: string;
  startedAt: string;
  endedAt: string;
  note: "timestamps and durations are claimed by the worker, not independently observed";
}

export interface EvidenceBundle {
  files: Record<string, Uint8Array>;
  manifest: EvidenceManifest;
  evidenceHash: Hex;
  results: ResultsDocument;
}

export const RESULTS_FILE = "results.json";
export const METADATA_FILE = "manifest.json";

export function buildEvidence(input: {
  agreement: Agreement;
  suite: Suite;
  attemptId: string;
  observations: Observation[];
  observedRevision: Sha256Label | null;
  startedAt: string;
  endedAt: string;
  runner: { name: string; version: string };
  commitmentSalt: Hex32;
}): EvidenceBundle {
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
  const manifest: EvidenceManifest = {
    type: "fedora.evidence-manifest",
    schemaVersion: "1.0",
    jobId: a.jobId,
    termsHash: termsHash(a),
    serviceVersionHash: a.serviceVersionHash,
    attemptId: input.attemptId,
    suiteHash: suiteHash(input.suite),
    revision: a.revision,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    files: Object.entries(files).map(
      ([name, bytes]): EvidenceFile => ({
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
  return { files, manifest, evidenceHash: evidenceHash(manifest), results };
}

/** Structural check of a results.json the evaluator received. Returns issues; empty means well-formed. */
export function resultsIssues(doc: unknown): string[] {
  const issues: string[] = [];
  if (!doc || typeof doc !== "object") return ["not an object"];
  const r = doc as Partial<ResultsDocument>;
  if (r.type !== "fedora.api-replay-results") issues.push("type");
  if (r.schemaVersion !== "1.0") issues.push("schemaVersion");
  if (r.profile !== "api-replay-v1") issues.push("profile");
  if (typeof r.jobId !== "string") issues.push("jobId");
  if (typeof r.suiteHash !== "string") issues.push("suiteHash");
  if (!Array.isArray(r.observations)) return [...issues, "observations"];
  for (const [i, o] of r.observations.entries()) {
    const okOutcome = o && ["PASS", "FAIL", "ERROR"].includes(o.outcome);
    const okStatus = o && (o.status === null || Number.isInteger(o.status));
    if (!o || typeof o.testId !== "string" || !okOutcome || !okStatus)
      issues.push(`observations/${i}`);
  }
  return issues;
}

export { subjectOutcome };
