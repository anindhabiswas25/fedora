/**
 * data-transform-v1 payload schemas. Their sha256(JCS) are the descriptor's schema refs, so changing one
 * changes the profile version. The recipe is data, not code: only the fixed operations of
 * normalize-dedupe-v1 exist (no formulas, no expressions, no user code).
 */
const columnName = { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" } as const;
const count = { type: "integer", minimum: 0, maximum: 100000 } as const;
const amount = { type: "string", pattern: "^-?[0-9]{1,40}(\\.[0-9]{1,8})?$" } as const;

export const DATA_TRANSFORM_SCHEMAS = {
  /** Agreement `input`: the dataset (inline, public synthetic data only) and the exact recipe. */
  input: {
    type: "object",
    additionalProperties: false,
    required: ["dataset", "recipe"],
    properties: {
      dataset: {
        type: "object",
        additionalProperties: false,
        required: ["format", "content"],
        properties: {
          format: { const: "csv" },
          content: { type: "string", minLength: 1, maxLength: 65536 },
        },
      },
      recipe: {
        type: "object",
        additionalProperties: false,
        required: ["id", "columns", "keyColumns", "dedupe", "totals"],
        properties: {
          id: { const: "normalize-dedupe-v1" },
          columns: {
            type: "array",
            minItems: 1,
            maxItems: 32,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name", "source", "type", "required"],
              properties: {
                name: columnName,
                source: { type: "string", minLength: 1, maxLength: 128 },
                type: { enum: ["string", "integer", "decimal", "date"] },
                required: { type: "boolean" },
                decimals: { type: "integer", minimum: 0, maximum: 8 },
                case: { enum: ["none", "lower", "upper"] },
              },
            },
          },
          keyColumns: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            uniqueItems: true,
            items: columnName,
          },
          dedupe: { const: "keep-first" },
          totals: { type: "array", maxItems: 8, uniqueItems: true, items: columnName },
        },
      },
    },
  },
  /** Agreement `acceptance`: exact recomputation; nothing to negotiate in this version. */
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** report.json, the delivered validation report. */
  output: {
    type: "object",
    additionalProperties: false,
    required: [
      "type",
      "schemaVersion",
      "recipe",
      "inputRows",
      "outputRows",
      "duplicates",
      "invalid",
      "totals",
    ],
    properties: {
      type: { const: "fedora.data-transform-report" },
      schemaVersion: { const: "1.0" },
      recipe: { const: "normalize-dedupe-v1" },
      inputRows: count,
      outputRows: count,
      duplicates: count,
      invalid: count,
      totals: { type: "object", maxProperties: 8, additionalProperties: amount },
    },
  },
  /** Evidence manifest `summary`: row accounting the evaluator recomputes. */
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["inputRows", "outputRows", "duplicates", "invalid"],
    properties: { inputRows: count, outputRows: count, duplicates: count, invalid: count },
  },
  /** What the data showed: row accounting and totals of the transformed dataset. */
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["inputRows", "outputRows", "duplicates", "invalid", "totals"],
    properties: {
      inputRows: count,
      outputRows: count,
      duplicates: count,
      invalid: count,
      totals: { type: "object", maxProperties: 8, additionalProperties: amount },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
