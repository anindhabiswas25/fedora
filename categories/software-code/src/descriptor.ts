import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { CODE_SCHEMAS } from "./schemas.ts";

/**
 * code-test-v1 1.0.0 (plan Step 8; ADR-011). Immutable once registered. The evaluator runs each test case
 * in its own hardened sandbox container; hidden acceptance cases come from a sealed input.
 */
export const CODE_TEST_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "code-test-v1",
  version: "1.0.0",
  categoryIds: ["software.code"],
  description:
    "Runs the agreed data-driven test cases (visible, and hidden ones from a sealed input) against the " +
    "base commit or the provider's patch, one sandboxed container per case, twice; compares outside the " +
    "sandbox. A repair must pass every case; an inspection must report the visible results truthfully.",
  assuranceModes: ["a0-integrity", "a1-deterministic"],
  maxRisk: "low",
  supportedRuntimes: ["external"],
  schemas: {
    input: schemaRefOf(CODE_SCHEMAS.input),
    acceptance: schemaRefOf(CODE_SCHEMAS.acceptance),
    output: schemaRefOf(CODE_SCHEMAS.output),
    evidence: schemaRefOf(CODE_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(CODE_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["report.json"],
  allowedOperations: ["sandboxed_test"],
  qualification: {
    goldSetHash: "sha256:104eead7c879233b244957131d0bc72e9d428c865fe3a7f373b3ab50837e75b4",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-software-code",
    codeHash: "sha256:be806bae86678b1f621fa4b182addb11db02be0f16b7aff5d7e91377c4f16713",
  },
};
