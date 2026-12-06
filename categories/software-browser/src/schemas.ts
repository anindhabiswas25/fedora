/** browser-replay-v1 payload schemas (sha256(JCS) of each is a schema ref in the descriptor). */
const sha = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;
const outcome = { enum: ["PASS", "FAIL", "ERROR", "SKIPPED"] } as const;

export const BROWSER_SCHEMAS = {
  /** Agreement `input`: the approved target and release, and the exact scenario. */
  input: {
    type: "object",
    additionalProperties: false,
    required: ["targetRef", "revision", "scenario", "scenarioHash", "viewport"],
    properties: {
      targetRef: { type: "string", minLength: 1, maxLength: 128 },
      revision: sha,
      scenario: {
        type: "object",
        additionalProperties: false,
        required: ["id", "steps"],
        properties: {
          id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
          steps: {
            type: "array",
            minItems: 1,
            maxItems: 40,
            items: { type: "object", maxProperties: 4 },
          },
        },
      },
      scenarioHash: sha,
      viewport: {
        type: "object",
        additionalProperties: false,
        required: ["width", "height"],
        properties: {
          width: { type: "integer", minimum: 320, maximum: 1920 },
          height: { type: "integer", minimum: 320, maximum: 1080 },
        },
      },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** results.json. */
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "scenarioHash", "observedRevision", "steps"],
    properties: {
      type: { const: "fedora.browser-results" },
      schemaVersion: { const: "1.0" },
      scenarioHash: sha,
      observedRevision: { type: ["string", "null"] },
      steps: {
        type: "array",
        maxItems: 40,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["index", "op", "outcome", "observed"],
          properties: {
            index: { type: "integer", minimum: 0 },
            op: { enum: ["goto", "fill", "click", "expectText", "expectUrl"] },
            outcome,
            observed: { type: ["object", "null"], maxProperties: 3 },
          },
        },
      },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["steps", "passed", "failed"],
    properties: {
      steps: { type: "integer", minimum: 0 },
      passed: { type: "integer", minimum: 0 },
      failed: { type: "integer", minimum: 0 },
    },
  },
  /** What the replay found about the site, independent of whether the delivery is accepted. */
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["result", "steps", "notPassing"],
    properties: {
      result: { enum: ["NO_DEFECT_FOUND", "DEFECT_FOUND"] },
      steps: { type: "integer", minimum: 0 },
      notPassing: { type: "array", items: { type: "integer" } },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
