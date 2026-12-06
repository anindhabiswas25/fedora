import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { DATA_TRANSFORM_SCHEMAS } from "./schemas.ts";

/**
 * data-transform-v1 1.0.0 (plan Step 6), the first non-QA profile. Immutable once registered: a change to
 * the schemas, the verifier or recipe code (`codeHash`) or the gold set (`goldSetHash`) is a new version.
 * The conformance test recomputes both hashes from the sources.
 */
export const DATA_TRANSFORM_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "data-transform-v1",
  version: "1.0.0",
  categoryIds: ["data.transform"],
  description:
    "Recomputes the agreed normalize-dedupe-v1 recipe from the committed input and compares the output " +
    "byte for byte, with row conservation by key, totals, row mapping and formula-injection checks.",
  assuranceModes: ["a0-integrity", "a1-deterministic"],
  maxRisk: "low",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(DATA_TRANSFORM_SCHEMAS.input),
    acceptance: schemaRefOf(DATA_TRANSFORM_SCHEMAS.acceptance),
    output: schemaRefOf(DATA_TRANSFORM_SCHEMAS.output),
    evidence: schemaRefOf(DATA_TRANSFORM_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(DATA_TRANSFORM_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["output.csv", "mapping.json", "report.json"],
  allowedOperations: ["transform"],
  qualification: {
    goldSetHash: "sha256:e4e0426cee860bc4a417efe6e5cb545e0cc79a29cbb23dc738149380312f27ed",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-data-transform",
    codeHash: "sha256:435f28a1212e567bf67454cfb9e8d9202b6be25915ad02e8bbfd81a6bbf72151",
  },
};
