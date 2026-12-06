/**
 * code-test-v1 payload schemas. The repository is a small synthetic snapshot carried inline; tests are
 * data ({call, args, expect}), never code, so only the provider's patch ever executes, inside the sandbox.
 */
const sha = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;
const path = { type: "string", pattern: "^[A-Za-z0-9_][A-Za-z0-9_./-]{0,127}$" } as const;
const status = { enum: ["pass", "fail"] } as const;

export const CODE_SCHEMAS = {
  input: {
    type: "object",
    additionalProperties: false,
    required: ["mode", "toolchain", "repository", "baseHash", "tests"],
    properties: {
      mode: { enum: ["repair", "inspect"] },
      toolchain: { const: "python3.12" },
      repository: {
        type: "object",
        additionalProperties: false,
        required: ["files"],
        properties: {
          files: {
            type: "object",
            minProperties: 1,
            maxProperties: 40,
            propertyNames: path,
            additionalProperties: { type: "string", maxLength: 32768 },
          },
        },
      },
      /** sha256 of the canonical repository files: the commit the work is based on. */
      baseHash: sha,
      /** Files a repair may change or add (repair mode). */
      allowedFiles: { type: "array", maxItems: 16, uniqueItems: true, items: path },
      /** The visible test cases file in the repository (JSON {cases}). */
      tests: path,
      /** Hidden acceptance cases: a sealed input (ADR-011) holding JSON {cases}. */
      sealed: { type: "array", maxItems: 1, items: sha },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** report.json. */
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "mode", "baseHash", "results"],
    properties: {
      type: { const: "fedora.code-report" },
      schemaVersion: { const: "1.0" },
      mode: { enum: ["repair", "inspect"] },
      baseHash: sha,
      /** The provider's own results for the VISIBLE cases (after the patch, for a repair). */
      results: { type: "object", maxProperties: 64, additionalProperties: status },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["mode", "cases", "passed"],
    properties: {
      mode: { enum: ["repair", "inspect"] },
      cases: { type: "integer", minimum: 0 },
      passed: { type: "integer", minimum: 0 },
    },
  },
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["mode", "visible", "hidden", "failing", "runtime"],
    properties: {
      mode: { enum: ["repair", "inspect"] },
      visible: {
        type: "object",
        required: ["passed", "total"],
        properties: { passed: { type: "integer" }, total: { type: "integer" } },
      },
      hidden: {
        type: "object",
        required: ["passed", "total"],
        properties: { passed: { type: "integer" }, total: { type: "integer" } },
      },
      failing: { type: "array", items: { type: "string" } },
      /** Which sandbox runtime ran it: runsc (gVisor) or runc (local tests only). */
      runtime: { enum: ["runsc", "runc"] },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
