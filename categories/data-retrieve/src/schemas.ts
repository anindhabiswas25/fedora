/**
 * data-provenance-v1 payload schemas. Sources must be named in the agreement with a license the profile
 * accepts (owned, synthetic or an open license) and the address that signs their records; anything else
 * fails the input schema, so a request for an unlicensed source is never quoted (D-03).
 */
const id = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" } as const;
const field = { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" } as const;
const hash = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;

export const LICENSES = ["owned", "synthetic", "cc0-1.0", "cc-by-4.0"] as const;

export const PROVENANCE_SCHEMAS = {
  input: {
    type: "object",
    additionalProperties: false,
    required: ["sources", "query"],
    properties: {
      sources: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["sourceId", "baseUrl", "license", "sourceKey"],
          properties: {
            sourceId: id,
            baseUrl: { type: "string", pattern: "^https?://[^\\s]{1,200}$" },
            license: { enum: [...LICENSES] },
            /** The source's record-signing address: provenance is its EIP-191 signature on each recordHash. */
            sourceKey: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" },
            attribution: { type: "string", maxLength: 200 },
          },
        },
      },
      query: {
        type: "object",
        additionalProperties: false,
        required: ["recordType", "fields", "maxAgeSeconds", "limit"],
        properties: {
          recordType: field,
          filter: {
            type: "object",
            maxProperties: 4,
            additionalProperties: { type: "string", maxLength: 64 },
          },
          fields: { type: "array", minItems: 1, maxItems: 16, uniqueItems: true, items: field },
          maxAgeSeconds: { type: "integer", minimum: 60, maximum: 31536000 },
          limit: { type: "integer", minimum: 1, maximum: 500 },
        },
      },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** dataset.json. */
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "records"],
    properties: {
      type: { const: "fedora.retrieved-dataset" },
      schemaVersion: { const: "1.0" },
      records: {
        type: "array",
        maxItems: 500,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["sourceId", "recordId", "updatedAt", "fields", "recordHash", "signature"],
          properties: {
            sourceId: id,
            recordId: id,
            updatedAt: { type: "integer", minimum: 0 },
            fields: {
              type: "object",
              maxProperties: 16,
              additionalProperties: { type: ["string", "number", "boolean", "null"] },
            },
            recordHash: hash,
            signature: { type: "string", pattern: "^0x[0-9a-f]{130}$" },
          },
        },
      },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["records", "sources"],
    properties: {
      records: { type: "integer", minimum: 0 },
      sources: { type: "integer", minimum: 0 },
    },
  },
  /** What was established, and explicitly what was not. */
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["records", "bySource", "oldestUpdatedAt", "established", "notAssessed"],
    properties: {
      records: { type: "integer", minimum: 0 },
      bySource: { type: "object", additionalProperties: { type: "integer", minimum: 0 } },
      oldestUpdatedAt: { type: ["integer", "null"] },
      established: { const: ["license", "freshness", "source-signature-on-every-record"] },
      notAssessed: { const: ["completeness", "accuracy-of-source-data"] },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
