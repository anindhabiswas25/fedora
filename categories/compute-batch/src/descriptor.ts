import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { COMPUTE_SCHEMAS } from "./schemas.ts";

/**
 * compute-replay-v1 1.0.0 (plan Step 7). Immutable once registered: a change to the schemas, the
 * computations or verifier (`codeHash`) or the gold set (`goldSetHash`) is a new version.
 */
export const COMPUTE_REPLAY_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "compute-replay-v1",
  version: "1.0.0",
  categoryIds: ["compute.batch"],
  description:
    "Recomputes a reviewed deterministic computation (stats-v1, group-sum-v1) from the committed input " +
    "with exact arithmetic and compares every value within the agreement's frozen tolerance.",
  assuranceModes: ["a0-integrity", "a1-deterministic"],
  maxRisk: "low",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(COMPUTE_SCHEMAS.input),
    acceptance: schemaRefOf(COMPUTE_SCHEMAS.acceptance),
    output: schemaRefOf(COMPUTE_SCHEMAS.output),
    evidence: schemaRefOf(COMPUTE_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(COMPUTE_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["results.json"],
  allowedOperations: ["compute"],
  qualification: {
    goldSetHash: "sha256:e3a7f0abaf82f358d71dc3b8f82d26fd17d0236529841d05f86e7b57b8f2af18",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-compute-batch",
    codeHash: "sha256:3ab8fa33d02d26c86d68b8ca7919405b64956974264bac38e07c8ccafd1641a3",
  },
};
