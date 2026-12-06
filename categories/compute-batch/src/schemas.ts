/**
 * compute-replay-v1 payload schemas. Their sha256(JCS) are the descriptor's schema refs. Only the reviewed
 * computations exist (stats-v1, group-sum-v1); there is no user code, formula or expression.
 */
const name = { type: "string", pattern: "^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$" } as const;
const num = { type: ["string", "null"] } as const;

export const COMPUTE_SCHEMAS = {
  /** Agreement `input`: the computation, the result scale, the dataset (inline) and its parameters. */
  input: {
    type: "object",
    additionalProperties: false,
    required: ["computation", "scale", "dataset", "params"],
    properties: {
      computation: { enum: ["stats-v1", "group-sum-v1"] },
      scale: { type: "integer", minimum: 0, maximum: 8 },
      dataset: {
        type: "object",
        additionalProperties: false,
        required: ["rows"],
        properties: {
          rows: {
            type: "array",
            minItems: 1,
            maxItems: 5000,
            items: {
              type: "object",
              maxProperties: 16,
              additionalProperties: { type: ["string", "null"], maxLength: 64 },
            },
          },
        },
      },
      params: {
        type: "object",
        additionalProperties: false,
        properties: {
          columns: { type: "array", minItems: 1, maxItems: 8, uniqueItems: true, items: name },
          groupBy: name,
          sum: { type: "array", minItems: 1, maxItems: 8, uniqueItems: true, items: name },
        },
      },
    },
  },
  /** Agreement `acceptance`: the frozen tolerance, in units of the last place at `scale` (0 = exact). */
  acceptance: {
    type: "object",
    additionalProperties: false,
    properties: { toleranceUnits: { type: "integer", minimum: 0, maximum: 1000 } },
  },
  /** results.json. */
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "computation", "scale", "inputRows", "results"],
    properties: {
      type: { const: "fedora.compute-results" },
      schemaVersion: { const: "1.0" },
      computation: { enum: ["stats-v1", "group-sum-v1"] },
      scale: { type: "integer", minimum: 0, maximum: 8 },
      inputRows: { type: "integer", minimum: 0 },
      results: {
        type: "object",
        additionalProperties: false,
        properties: {
          columns: {
            type: "object",
            maxProperties: 8,
            additionalProperties: {
              type: "object",
              additionalProperties: false,
              required: ["count", "sum", "min", "max", "mean", "median", "variance", "stddev"],
              properties: {
                count: { type: "integer", minimum: 0 },
                sum: num,
                min: num,
                max: num,
                mean: num,
                median: num,
                variance: num,
                stddev: num,
              },
            },
          },
          groups: {
            type: "array",
            maxItems: 5000,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["key", "count", "sums"],
              properties: {
                key: { type: "string" },
                count: { type: "integer", minimum: 1 },
                sums: {
                  type: "object",
                  maxProperties: 8,
                  additionalProperties: { type: "string" },
                },
              },
            },
          },
          skipped: { type: "integer", minimum: 0 },
        },
      },
    },
  },
  /** Evidence manifest `summary`. */
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["computation", "inputRows", "outputs"],
    properties: {
      computation: { enum: ["stats-v1", "group-sum-v1"] },
      inputRows: { type: "integer", minimum: 0 },
      outputs: { type: "integer", minimum: 0 },
    },
  },
  /** The evaluator's own recomputed values: what the computation found. */
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["computation", "inputRows", "outputs", "resultsHash"],
    properties: {
      computation: { enum: ["stats-v1", "group-sum-v1"] },
      inputRows: { type: "integer", minimum: 0 },
      outputs: { type: "integer", minimum: 0 },
      resultsHash: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
