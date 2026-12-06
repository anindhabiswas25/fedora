import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { CONTENT_SCHEMAS } from "./schemas.ts";

/**
 * human-review-v1 1.0.0 (plan Step 11), the content.generate profile. Automated checks cover format,
 * length, sections, forbidden terms and declared rights; quality is accepted only by the agreed human
 * reviewer, who signs the verdict (ADR-012).
 */
export const HUMAN_REVIEW_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "human-review-v1",
  version: "1.0.0",
  categoryIds: ["content.generate"],
  description:
    "Checks a Markdown deliverable against its brief (length, required sections, forbidden terms) and its " +
    "rights statement against the agreed license. Quality is accepted only by the agreed human reviewer.",
  assuranceModes: ["a0-integrity", "a1-deterministic", "a4-human-review"],
  maxRisk: "supervised",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(CONTENT_SCHEMAS.input),
    acceptance: schemaRefOf(CONTENT_SCHEMAS.acceptance),
    output: schemaRefOf(CONTENT_SCHEMAS.output),
    evidence: schemaRefOf(CONTENT_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(CONTENT_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["content.md", "rights.json"],
  allowedOperations: ["generate"],
  qualification: {
    goldSetHash: "sha256:1cb3aeeb43ad711f5dcca3971774ae1033b8f773cb1116575fa0586bbe5c916d",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-content-generate",
    codeHash: "sha256:d935cfe29ae6af4f7be090df81fd774207f0ad8226164db29324d39c6295b71c",
  },
  review: "required",
};
