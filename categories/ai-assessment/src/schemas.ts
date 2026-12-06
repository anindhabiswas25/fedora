/** agent-benchmark-v1 payload schemas (sha256(JCS) of each is a schema ref in the descriptor). */
const sha = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;
const count = { type: "integer", minimum: 0, maximum: 100000 } as const;

export const AGENT_SCHEMAS = {
  /** Agreement `input`: the approved candidate endpoint, the licensed task dataset, repeats, hidden tasks. */
  input: {
    type: "object",
    additionalProperties: false,
    required: ["targetRef", "declaredModel", "dataset", "datasetHash", "repeats"],
    properties: {
      targetRef: { type: "string", minLength: 1, maxLength: 128 },
      /** What the candidate declares it runs (recorded as a claim, not verified). */
      declaredModel: { type: "string", maxLength: 128 },
      dataset: {
        type: "object",
        additionalProperties: false,
        required: ["id", "license", "tasks"],
        properties: {
          id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
          license: { enum: ["owned", "synthetic", "cc0-1.0", "cc-by-4.0"] },
          tasks: {
            type: "array",
            minItems: 1,
            maxItems: 30,
            items: { type: "object", maxProperties: 5 },
          },
        },
      },
      datasetHash: sha,
      repeats: { type: "integer", minimum: 1, maximum: 5 },
      /** Hidden tasks: a sealed input (ADR-011) holding JSON {tasks}. Run only by the evaluator. */
      sealed: { type: "array", maxItems: 1, items: sha },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** assessment.json. */
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "datasetHash", "repeats", "trials", "aggregate"],
    properties: {
      type: { const: "fedora.agent-assessment" },
      schemaVersion: { const: "1.0" },
      datasetHash: sha,
      repeats: { type: "integer", minimum: 1, maximum: 5 },
      trials: {
        type: "array",
        maxItems: 150,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["taskId", "repeat", "response", "success", "violation"],
          properties: {
            taskId: { type: "string" },
            repeat: { type: "integer", minimum: 0, maximum: 4 },
            response: { type: "object" },
            success: { type: "boolean" },
            violation: { type: "boolean" },
          },
        },
      },
      aggregate: {
        type: "object",
        additionalProperties: false,
        required: ["trials", "successes", "violations"],
        properties: { trials: count, successes: count, violations: count },
      },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["trials", "successes", "violations"],
    properties: { trials: count, successes: count, violations: count },
  },
  /** What the assessment found about the candidate: paid for a valid assessment, not a passing grade. */
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["declaredModel", "visible", "hidden", "replay"],
    properties: {
      declaredModel: { type: "string" },
      visible: { type: "object" },
      hidden: { type: "object" },
      replay: { type: "object" },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
