/**
 * document-grounding-v1 payload schemas. Synthetic documents only (PRD v2 §17.4): the document travels in
 * the agreement as text, so the data class rules decide who may receive it.
 */
import { ANOMALIES, FIELDS } from "./parse.ts";

const name = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$" } as const;
const hash = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;
const pos = { type: ["integer", "null"], minimum: 1, maximum: 100000 } as const;

export const EXTRACTION_SCHEMAS = {
  input: {
    type: "object",
    additionalProperties: false,
    required: ["document", "fields", "lineItems", "knownInvoiceNumbers", "confidenceThreshold"],
    properties: {
      document: {
        type: "object",
        additionalProperties: false,
        required: ["name", "format", "text"],
        properties: {
          name,
          format: { const: "synthetic-invoice-text-v1" },
          text: { type: "string", minLength: 1, maxLength: 32768 },
        },
      },
      fields: {
        type: "array",
        minItems: 1,
        uniqueItems: true,
        items: { enum: [...FIELDS] },
      },
      lineItems: { type: "boolean" },
      /** Invoice numbers the buyer already holds: a match must be flagged DUPLICATE_INVOICE. */
      knownInvoiceNumbers: {
        type: "array",
        maxItems: 100,
        uniqueItems: true,
        items: { type: "string", minLength: 1, maxLength: 64 },
      },
      /** A field reported below this confidence goes to human review. */
      confidenceThreshold: { type: "number", minimum: 0, maximum: 1 },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** extraction.json. */
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "documentSha256", "fields", "lineItems", "anomalies"],
    properties: {
      type: { const: "fedora.document-extraction" },
      schemaVersion: { const: "1.0" },
      documentSha256: hash,
      fields: {
        type: "object",
        propertyNames: { enum: [...FIELDS] },
        additionalProperties: {
          type: "object",
          additionalProperties: false,
          required: ["value", "page", "line", "confidence"],
          properties: {
            /** null: the provider could not read the field (it then goes to review). */
            value: { type: ["string", "null"], maxLength: 200 },
            page: pos,
            line: pos,
            confidence: { type: "number", minimum: 0, maximum: 1 },
          },
        },
      },
      lineItems: {
        type: "array",
        maxItems: 200,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["description", "quantity", "unitPrice", "amount", "page", "line"],
          properties: {
            description: { type: "string", minLength: 1, maxLength: 200 },
            quantity: { type: "string", pattern: "^[0-9]{1,6}$" },
            unitPrice: { type: "string", pattern: "^[0-9]{1,12}\\.[0-9]{2}$" },
            amount: { type: "string", pattern: "^[0-9]{1,12}\\.[0-9]{2}$" },
            page: { type: "integer", minimum: 1, maximum: 100000 },
            line: { type: "integer", minimum: 1, maximum: 100000 },
          },
        },
      },
      anomalies: { type: "array", uniqueItems: true, items: { enum: [...ANOMALIES] } },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["fields", "lineItems", "anomalies"],
    properties: {
      fields: { type: "integer", minimum: 0 },
      lineItems: { type: "integer", minimum: 0 },
      anomalies: { type: "integer", minimum: 0 },
    },
  },
  /** What was extracted and established; no payment is ever initiated from it. */
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: [
      "documentSha256",
      "values",
      "lineItems",
      "anomalies",
      "needsReview",
      "established",
      "notAssessed",
      "paymentInitiated",
    ],
    properties: {
      documentSha256: hash,
      values: {
        type: "object",
        propertyNames: { enum: [...FIELDS] },
        additionalProperties: { type: ["string", "null"] },
      },
      lineItems: { type: "integer", minimum: 0 },
      anomalies: { type: "array", items: { enum: [...ANOMALIES] } },
      /** Fields and anomalies a human must look at; non-empty only under review terms. */
      needsReview: { type: "array", items: { type: "string", maxLength: 64 } },
      established: {
        const: [
          "values-match-independent-parse",
          "values-grounded-in-document",
          "anomalies-flagged",
        ],
      },
      notAssessed: { const: ["authenticity-of-document", "whether-to-pay"] },
      paymentInitiated: { const: false },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
