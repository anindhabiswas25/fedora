import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { PROVENANCE_SCHEMAS } from "./schemas.ts";

/**
 * data-provenance-v1 1.0.0 (plan Step 7). Immutable once registered: a change to the schemas, the verifier
 * or provenance rules (`codeHash`) or the gold set (`goldSetHash`) is a new version.
 */
export const DATA_PROVENANCE_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "data-provenance-v1",
  version: "1.0.0",
  categoryIds: ["data.retrieve"],
  description:
    "Checks a retrieved dataset against the agreement's licensed sources: license, freshness, query scope, " +
    "record hashes and a deterministic sample refetched from the source. Completeness and the accuracy of " +
    "the source data are not assessed.",
  assuranceModes: ["a0-integrity", "a2-source-grounded"],
  maxRisk: "low",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(PROVENANCE_SCHEMAS.input),
    acceptance: schemaRefOf(PROVENANCE_SCHEMAS.acceptance),
    output: schemaRefOf(PROVENANCE_SCHEMAS.output),
    evidence: schemaRefOf(PROVENANCE_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(PROVENANCE_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["dataset.json"],
  allowedOperations: ["retrieve"],
  qualification: {
    goldSetHash: "sha256:13ca3d32872e7e08f2f79f670306568c7ce04b346a1064fafa69919b664d75d3",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-data-retrieve",
    codeHash: "sha256:eacbd487e16752c956fd80f6c05302a66d76a6ab6f5da875d31db04466ceb72d",
  },
};
