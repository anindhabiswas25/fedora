import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { MONITOR_SCHEMAS } from "./schemas.ts";

/**
 * monitor-check-v1 1.0.0 (plan Step 11), the operations.monitor profile: one scheduled check of an approved
 * target's approved paths, re-probed independently by the evaluator.
 */
export const MONITOR_CHECK_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "monitor-check-v1",
  version: "1.0.0",
  categoryIds: ["operations.monitor"],
  description:
    "Checks that the agreed paths of an approved target were checked inside the planned window and that " +
    "the stated health follows from the observations, then re-probes each path. A confirmed outage is a " +
    "valid finding; a check not performed is rejected; a contradicted report abstains.",
  assuranceModes: ["a0-integrity", "a1-deterministic"],
  maxRisk: "low",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(MONITOR_SCHEMAS.input),
    acceptance: schemaRefOf(MONITOR_SCHEMAS.acceptance),
    output: schemaRefOf(MONITOR_SCHEMAS.output),
    evidence: schemaRefOf(MONITOR_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(MONITOR_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["report.json"],
  allowedOperations: ["monitor_check"],
  qualification: {
    goldSetHash: "sha256:e3d92fdd2361bbe15d93375012c00aac9e181b1a4cf14c1bfeddc6802a4f4d62",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-operations-monitor",
    codeHash: "sha256:03873064773027c6eba15b8b9017649f850bb154465603a05f54aff9f600c5d1",
  },
};
