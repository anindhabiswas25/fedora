import { canonicalize, type Hex32, sha256Label } from "@fedora/domain";
import { inputHashOf } from "@fedora/plugin-sdk";
import { evidenceHash, termsHash } from "@fedora/qday";
import type { AgreementV2, EvidenceFileV2, EvidenceManifestV2 } from "@fedora/schemas";
import type { Hex } from "viem";
import { MAPPING_FILE, OUTPUT_FILE, REPORT_FILE, type TransformResult } from "./recipe.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);

/** The three delivered files exactly as data-transform-v1 defines them (JSON as RFC 8785 bytes). */
export function filesOf(
  r: Pick<TransformResult, "csv" | "mapping" | "report">,
): Record<string, Uint8Array> {
  return {
    [OUTPUT_FILE]: utf8(r.csv),
    [MAPPING_FILE]: utf8(canonicalize(r.mapping)),
    [REPORT_FILE]: utf8(canonicalize(r.report)),
  };
}

const MEDIA: Record<string, "text/plain" | "application/json"> = {
  [OUTPUT_FILE]: "text/plain",
  [MAPPING_FILE]: "application/json",
  [REPORT_FILE]: "application/json",
};

/** A v2 evidence manifest over the given files; outputHash commits to report.json. */
export function buildDataTransformEvidence(input: {
  agreement: AgreementV2;
  files: Record<string, Uint8Array>;
  summary: Record<string, number>;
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
    endedAt: "2027-01-15T08:00:01Z",
    runtimeDeclared: "gold-runner/1.0.0",
    files: Object.keys(input.files)
      .sort()
      .map(
        (name): EvidenceFileV2 => ({
          name,
          sha256: sha256Label(input.files[name] as Uint8Array),
          bytes: (input.files[name] as Uint8Array).length,
          mediaType: MEDIA[name] ?? "text/plain",
        }),
      ),
    summary: input.summary,
    commitmentSalt: input.commitmentSalt,
  };
  return { manifest, evidenceHash: evidenceHash(manifest) };
}
