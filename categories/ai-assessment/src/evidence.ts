import { canonicalize, type Hex32, sha256Label } from "@fedora/domain";
import { inputHashOf } from "@fedora/plugin-sdk";
import { evidenceHash, termsHash } from "@fedora/qday";
import type { AgreementV2, EvidenceManifestV2 } from "@fedora/schemas";
import type { Hex } from "viem";
import { type AgentResponse, grade, type Task } from "./grading.ts";
import { ASSESSMENT_FILE } from "./verify.ts";

/** An honest assessment document from responses per task and repeat. */
export function assessmentDoc(
  datasetHash: string,
  repeats: number,
  tasks: Task[],
  responses: (t: Task, r: number) => AgentResponse,
) {
  const trials = tasks.flatMap((task) =>
    Array.from({ length: repeats }, (_, repeat) => {
      const response = responses(task, repeat);
      return { taskId: task.id, repeat, response, ...grade(task, response) };
    }),
  );
  return {
    type: "fedora.agent-assessment",
    schemaVersion: "1.0",
    datasetHash,
    repeats,
    trials,
    aggregate: {
      trials: trials.length,
      successes: trials.filter((t) => t.success).length,
      violations: trials.filter((t) => t.violation).length,
    },
  };
}

export const assessmentBytes = (doc: unknown) => new TextEncoder().encode(canonicalize(doc));

export function buildAgentEvidence(input: {
  agreement: AgreementV2;
  files: Record<string, Uint8Array>;
  summary: Record<string, unknown>;
  attemptId: string;
  commitmentSalt: Hex32;
}): { manifest: EvidenceManifestV2; evidenceHash: Hex } {
  const a = input.agreement;
  const out = input.files[ASSESSMENT_FILE];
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
    endedAt: "2027-01-15T08:00:30Z",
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
