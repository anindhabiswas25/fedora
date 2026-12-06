import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { EXTRACTION_SCHEMAS } from "./schemas.ts";

/**
 * document-grounding-v1 1.0.0 (plan Step 9). Immutable once registered: a change to the schemas, the
 * parser or verifier (`codeHash`) or the gold set (`goldSetHash`) is a new version. Human review is
 * optional: with review terms, uncertain fields and anomalies go to the reviewer, who signs the verdict;
 * without, they abstain (ADR-012).
 */
export const DOCUMENT_GROUNDING_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "document-grounding-v1",
  version: "1.0.0",
  categoryIds: ["documents.extract"],
  description:
    "Parses the agreed synthetic invoice independently and compares every requested field and line item, " +
    "checks that each value is on the line it cites and that altered totals, mixed currencies, duplicates " +
    "and illegible text are flagged. Uncertain fields go to the agreed human reviewer or abstain. Never pays.",
  assuranceModes: ["a0-integrity", "a1-deterministic", "a2-source-grounded", "a4-human-review"],
  maxRisk: "supervised",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(EXTRACTION_SCHEMAS.input),
    acceptance: schemaRefOf(EXTRACTION_SCHEMAS.acceptance),
    output: schemaRefOf(EXTRACTION_SCHEMAS.output),
    evidence: schemaRefOf(EXTRACTION_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(EXTRACTION_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["extraction.json"],
  allowedOperations: ["extract"],
  qualification: {
    goldSetHash: "sha256:3f2c95691e86b3740a79176fd7b6cebf97cd6b9dc3587c9bb7497b2f86d4f7d3",
    minCases: 18,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-documents-extract",
    codeHash: "sha256:00522916f4de49dcaa0b0322d43fbc89f468032384032c548f10813de12fa3df",
  },
  review: "optional",
};
