import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { API_REPLAY_SCHEMAS } from "./schemas.ts";

/**
 * api-replay-v1 1.0.0, the first registered profile version (plan Step 4). Immutable once registered: a
 * change to the schemas, the verifier (`codeHash`) or the gold set (`goldSetHash`) is a new version. The
 * conformance test recomputes both hashes from the sources.
 */
export const API_REPLAY_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "api-replay-v1",
  version: "1.0.0",
  categoryIds: ["software.api"],
  description:
    "Replays a pinned API suite twice against the approved staging target at the agreed revision and " +
    "compares the runs with the provider's report. Defects found are the subject outcome, not a rejection.",
  assuranceModes: ["a0-integrity", "a1-deterministic"],
  maxRisk: "low",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(API_REPLAY_SCHEMAS.input),
    acceptance: schemaRefOf(API_REPLAY_SCHEMAS.acceptance),
    output: schemaRefOf(API_REPLAY_SCHEMAS.output),
    evidence: schemaRefOf(API_REPLAY_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(API_REPLAY_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["results.json", "manifest.json"],
  allowedOperations: ["approved_test"],
  qualification: {
    goldSetHash: "sha256:3afa65f2024c00ebf4147c33c62cf84b01b6d66ba2a7b529100a638a7344cf53",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-software-api",
    codeHash: "sha256:af7b18d8be7f20122407358bbbea7ba809c8adb44916f6cece6eae5ea5aebb85",
  },
};
