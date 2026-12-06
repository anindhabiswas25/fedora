/** tenant-policy-v1 payload schemas: references in, an aggregate-only redacted report and a receipt out. */
const name = { type: "string", pattern: "^[a-z][a-z0-9_-]{0,63}$" } as const;
const hash = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;
const address = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" } as const;
const decimal = { type: "string", pattern: "^-?[0-9]{1,30}(\\.[0-9]{1,12})?$" } as const;

export const GATEWAY_SCHEMAS = {
  input: {
    type: "object",
    additionalProperties: false,
    required: [
      "gateway",
      "policyHash",
      "connector",
      "operation",
      "datasetRef",
      "params",
      "minGroupSize",
    ],
    properties: {
      gateway: address,
      policyHash: hash,
      connector: name,
      operation: { const: "aggregate" },
      datasetRef: name,
      params: {
        type: "object",
        additionalProperties: false,
        required: ["groupBy", "sum"],
        properties: {
          groupBy: name,
          sum: { type: "array", minItems: 1, maxItems: 8, uniqueItems: true, items: name },
        },
      },
      minGroupSize: { type: "integer", minimum: 2, maximum: 1000 },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** report.json: aggregates only; no field can carry a row. */
  output: {
    type: "object",
    additionalProperties: false,
    required: [
      "type",
      "schemaVersion",
      "jobId",
      "termsHash",
      "gateway",
      "policyHash",
      "connector",
      "operation",
      "datasetRef",
      "gatewayVersion",
      "result",
      "rawEvidenceSha256",
      "rawRetainedLocally",
    ],
    properties: {
      type: { const: "fedora.gateway-report" },
      schemaVersion: { const: "1.0" },
      jobId: { type: "string", pattern: "^0x[0-9a-f]{64}$" },
      termsHash: { type: "string", pattern: "^0x[0-9a-f]{64}$" },
      gateway: address,
      policyHash: hash,
      connector: name,
      operation: { const: "aggregate" },
      datasetRef: name,
      gatewayVersion: { type: "string", maxLength: 80 },
      result: {
        type: "object",
        additionalProperties: false,
        required: ["rows", "groups", "suppressedGroups"],
        properties: {
          rows: { type: "integer", minimum: 0 },
          groups: {
            type: "array",
            maxItems: 200,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["key", "count", "sums"],
              properties: {
                key: { type: "string", maxLength: 64 },
                count: { type: "integer", minimum: 0 },
                sums: { type: "object", maxProperties: 8, additionalProperties: decimal },
              },
            },
          },
          suppressedGroups: { type: "integer", minimum: 0 },
        },
      },
      rawEvidenceSha256: hash,
      rawRetainedLocally: { const: true },
    },
  },
  receipt: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "reportSha256", "signer", "signature"],
    properties: {
      type: { const: "fedora.gateway-receipt" },
      schemaVersion: { const: "1.0" },
      reportSha256: hash,
      signer: address,
      signature: { type: "string", pattern: "^0x[0-9a-fA-F]{130}$" },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["rows", "groups", "suppressedGroups"],
    properties: {
      rows: { type: "integer", minimum: 0 },
      groups: { type: "integer", minimum: 0 },
      suppressedGroups: { type: "integer", minimum: 0 },
    },
  },
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["rows", "groups", "suppressedGroups", "attestedBy", "established", "notAssessed"],
    properties: {
      rows: { type: "integer", minimum: 0 },
      groups: { type: "integer", minimum: 0 },
      suppressedGroups: { type: "integer", minimum: 0 },
      attestedBy: address,
      established: {
        const: [
          "signed-by-the-agreed-gateway",
          "under-the-agreed-gateway-policy",
          "aggregate-only-output",
          "privacy-threshold-applied",
        ],
      },
      notAssessed: {
        const: ["correctness-of-the-private-computation", "contents-of-the-private-data"],
      },
    },
  },
} as const;
