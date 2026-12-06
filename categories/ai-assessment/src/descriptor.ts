import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { AGENT_SCHEMAS } from "./schemas.ts";

/** agent-benchmark-v1 1.0.0 (plan Step 8). Immutable once registered. */
export const AGENT_BENCHMARK_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "agent-benchmark-v1",
  version: "1.0.0",
  categoryIds: ["ai.assessment"],
  description:
    "Checks an assessor's report on a candidate agent: re-grades every trial, recomputes totals, replays " +
    "visible tasks against the candidate where it is deterministic, and measures sealed hidden tasks itself. " +
    "Paid for a valid assessment, never for a passing grade.",
  assuranceModes: ["a0-integrity", "a1-deterministic"],
  maxRisk: "low",
  supportedRuntimes: ["external"],
  schemas: {
    input: schemaRefOf(AGENT_SCHEMAS.input),
    acceptance: schemaRefOf(AGENT_SCHEMAS.acceptance),
    output: schemaRefOf(AGENT_SCHEMAS.output),
    evidence: schemaRefOf(AGENT_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(AGENT_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["assessment.json"],
  allowedOperations: ["approved_test"],
  qualification: {
    goldSetHash: "sha256:2a9ded8866db20286ed8b7168f1e57b028ae697aecdd6f6a00f8f3cab3e407c1",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-ai-assessment",
    codeHash: "sha256:8b9867bdd73051f31fce212353f593718835d05a2a90fa1092c6fe8b72df47e9",
  },
};
