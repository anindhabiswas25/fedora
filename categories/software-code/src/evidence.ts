import { canonicalize, type Hex32, sha256Label } from "@fedora/domain";
import { inputHashOf } from "@fedora/plugin-sdk";
import { evidenceHash, termsHash } from "@fedora/qday";
import type { AgreementV2, EvidenceManifestV2 } from "@fedora/schemas";
import type { Hex } from "viem";
import { PATCH_FILE, REPORT_FILE } from "./verify.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);

/** The delivered files: report.json, and patch.json for a repair (RFC 8785 JSON). */
export function codeFiles(input: {
  mode: "repair" | "inspect";
  baseHash: string;
  results: Record<string, "pass" | "fail">;
  changes?: { path: string; content: string }[];
}): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {
    [REPORT_FILE]: utf8(
      canonicalize({
        type: "fedora.code-report",
        schemaVersion: "1.0",
        mode: input.mode,
        baseHash: input.baseHash,
        results: input.results,
      }),
    ),
  };
  if (input.mode === "repair")
    files[PATCH_FILE] = utf8(
      canonicalize({
        type: "fedora.code-patch",
        schemaVersion: "1.0",
        baseHash: input.baseHash,
        changes: input.changes ?? [],
      }),
    );
  return files;
}

export const summaryOf = (mode: "repair" | "inspect", results: Record<string, string>) => ({
  mode,
  cases: Object.keys(results).length,
  passed: Object.values(results).filter((v) => v === "pass").length,
});

export function buildCodeEvidence(input: {
  agreement: AgreementV2;
  files: Record<string, Uint8Array>;
  summary: Record<string, unknown>;
  attemptId: string;
  commitmentSalt: Hex32;
}): { manifest: EvidenceManifestV2; evidenceHash: Hex } {
  const a = input.agreement;
  const report = input.files[REPORT_FILE];
  const manifest: EvidenceManifestV2 = {
    type: "fedora.evidence-manifest",
    schemaVersion: "2.0",
    jobId: a.jobId,
    termsHash: termsHash(a) as Hex32,
    serviceVersionHash: a.serviceVersionHash,
    profile: a.profile,
    attemptId: input.attemptId,
    inputHash: inputHashOf(a.input),
    ...(report ? { outputHash: sha256Label(report) } : {}),
    startedAt: "2027-01-15T08:00:00Z",
    endedAt: "2027-01-15T08:00:09Z",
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
