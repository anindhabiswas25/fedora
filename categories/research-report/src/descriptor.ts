import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { RESEARCH_SCHEMAS } from "./schemas.ts";

/**
 * research-source-v1 1.0.0 (plan Step 9). Immutable once registered: a change to the schemas, the
 * verifier or text rules (`codeHash`) or the gold set (`goldSetHash`) is a new version. Human review is
 * required: the automated checks only propose (ADR-012).
 */
export const RESEARCH_SOURCE_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "research-source-v1",
  version: "1.0.0",
  categoryIds: ["research.report"],
  description:
    "Checks a sourced report against an approved corpus: approved and unedited sources, date range, verbatim " +
    "excerpts in the cited paragraphs, citations for every material claim and coverage. Whether excerpts " +
    "support the claims is decided by the agreed human reviewer, who signs the verdict.",
  assuranceModes: ["a0-integrity", "a2-source-grounded", "a4-human-review"],
  maxRisk: "supervised",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(RESEARCH_SCHEMAS.input),
    acceptance: schemaRefOf(RESEARCH_SCHEMAS.acceptance),
    output: schemaRefOf(RESEARCH_SCHEMAS.output),
    evidence: schemaRefOf(RESEARCH_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(RESEARCH_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["report.json", "sources.json"],
  allowedOperations: ["research"],
  qualification: {
    goldSetHash: "sha256:ff0c19c66ea94b1d22d638fcc7c60eb7ff17a486795f93d8c1f8258e6deb32f3",
    minCases: 14,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-research-report",
    codeHash: "sha256:68eda89ba176c07901f69cb5be807951ecc63737424e94bb8d7956079bb80956",
  },
  review: "required",
};
