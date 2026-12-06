import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { BROWSER_SCHEMAS } from "./schemas.ts";

/** browser-replay-v1 1.0.0 (plan Step 8). Immutable once registered. */
export const BROWSER_REPLAY_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "browser-replay-v1",
  version: "1.0.0",
  categoryIds: ["software.browser"],
  description:
    "Replays the agreed data-only scenario twice in fresh, confined browser sessions against the approved " +
    "target at the agreed release and compares every step with the provider's report. A broken step " +
    "reported truthfully is a delivered job.",
  assuranceModes: ["a0-integrity", "a1-deterministic"],
  maxRisk: "low",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(BROWSER_SCHEMAS.input),
    acceptance: schemaRefOf(BROWSER_SCHEMAS.acceptance),
    output: schemaRefOf(BROWSER_SCHEMAS.output),
    evidence: schemaRefOf(BROWSER_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(BROWSER_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["results.json"],
  allowedOperations: ["approved_test"],
  qualification: {
    goldSetHash: "sha256:d455a7ff4b105664a1d7efed2d11bd2ddf0a4db8bc7f3098438299fd4910ac69",
    minCases: 12,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-software-browser",
    codeHash: "sha256:4a730816a64cb68f3563445d4fac5ca5f36df0f2595f435f672d92006608f450",
  },
};
