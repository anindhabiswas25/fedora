/**
 * api-replay-v1 payload schemas (v2 documents). Their sha256(JCS) are the descriptor's schema refs, so
 * changing one changes the profile version.
 */
const sha256 = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;

export const API_REPLAY_SCHEMAS = {
  /** Agreement `input`: which pinned suite, against which approved target, at which revision. */
  input: {
    type: "object",
    additionalProperties: false,
    required: ["targetRef", "suiteId", "suiteHash", "revision"],
    properties: {
      targetRef: { type: "string", minLength: 1, maxLength: 128 },
      suiteId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
      suiteHash: sha256,
      revision: sha256,
    },
  },
  /** Agreement `acceptance`: nothing to negotiate; replay is fixed at two independent runs. */
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** results.json, the delivered output. */
  output: {
    type: "object",
    required: ["type", "schemaVersion", "profile", "jobId", "suiteHash", "observations"],
    properties: {
      type: { const: "fedora.api-replay-results" },
      schemaVersion: { const: "1.0" },
      profile: { const: "api-replay-v1" },
      jobId: { type: "string", pattern: "^0x[0-9a-f]{64}$" },
      suiteHash: sha256,
      observations: { type: "array", maxItems: 50 },
    },
  },
  /** Evidence manifest `summary`: counts the evaluator recomputes from results.json. */
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["executed", "passed", "failed", "errors"],
    properties: {
      executed: { type: "integer", minimum: 0 },
      passed: { type: "integer", minimum: 0 },
      failed: { type: "integer", minimum: 0 },
      errors: { type: "integer", minimum: 0 },
    },
  },
  /** What the replay found about the API under test; independent of whether the delivery is accepted. */
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["result", "executed", "notPassing"],
    properties: {
      result: { enum: ["NO_DEFECT_FOUND", "DEFECT_FOUND"] },
      executed: { type: "integer", minimum: 0 },
      notPassing: { type: "array", items: { type: "string" } },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
