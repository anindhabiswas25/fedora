/** human-review-v1 payload schemas: a creative brief in, a Markdown deliverable and a rights statement out. */
import { LICENSES, THIRD_PARTY_LICENSES } from "./content.ts";

const term = { type: "string", minLength: 1, maxLength: 60 } as const;

export const CONTENT_SCHEMAS = {
  input: {
    type: "object",
    additionalProperties: false,
    required: [
      "brief",
      "format",
      "minWords",
      "maxWords",
      "requiredHeadings",
      "forbiddenTerms",
      "license",
    ],
    properties: {
      brief: { type: "string", minLength: 1, maxLength: 4000 },
      format: { const: "markdown" },
      minWords: { type: "integer", minimum: 1, maximum: 20000 },
      maxWords: { type: "integer", minimum: 1, maximum: 20000 },
      requiredHeadings: { type: "array", maxItems: 12, uniqueItems: true, items: term },
      forbiddenTerms: { type: "array", maxItems: 30, uniqueItems: true, items: term },
      license: { enum: [...LICENSES] },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** rights.json (content.md is Markdown, checked by the verifier). */
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "license", "originalWork", "thirdPartyMaterial"],
    properties: {
      type: { const: "fedora.content-rights" },
      schemaVersion: { const: "1.0" },
      license: { type: "string", maxLength: 60 },
      originalWork: { type: "boolean" },
      thirdPartyMaterial: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["source", "license"],
          properties: {
            source: { type: "string", minLength: 1, maxLength: 300 },
            license: { type: "string", maxLength: 60 },
          },
        },
      },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["words", "headings"],
    properties: {
      words: { type: "integer", minimum: 0 },
      headings: { type: "integer", minimum: 0 },
    },
  },
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["words", "headings", "license", "thirdPartyMaterial", "established", "notAssessed"],
    properties: {
      words: { type: "integer", minimum: 0 },
      headings: { type: "array", items: { type: "string" } },
      license: { enum: [...LICENSES] },
      thirdPartyMaterial: { type: "integer", minimum: 0 },
      established: {
        const: ["format", "length", "required-sections", "no-forbidden-terms", "declared-rights"],
      },
      notAssessed: {
        const: ["quality", "originality-beyond-the-declaration", "fitness-for-purpose"],
      },
    },
  },
  thirdPartyLicenses: [...THIRD_PARTY_LICENSES],
} as const;
