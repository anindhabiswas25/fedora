/**
 * research-source-v1 payload schemas. The buyer approves a corpus of sources by sha256 (with title,
 * publication date and license) and a date range; the provider writes a report whose every citation is a
 * verbatim excerpt from a numbered paragraph of an approved source, and delivers the source texts it cited.
 */
const id = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$" } as const;
const date = { type: "string", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" } as const;
const hash = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;

export const SOURCE_LICENSES = ["owned", "synthetic", "cc0-1.0", "cc-by-4.0"] as const;

export const RESEARCH_SCHEMAS = {
  input: {
    type: "object",
    additionalProperties: false,
    required: ["question", "sources", "dateRange", "coverage", "maxClaims"],
    properties: {
      question: { type: "string", minLength: 1, maxLength: 1000 },
      sources: {
        type: "array",
        minItems: 1,
        maxItems: 12,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["sourceId", "title", "publishedAt", "license", "sha256"],
          properties: {
            sourceId: id,
            title: { type: "string", minLength: 1, maxLength: 200 },
            publishedAt: date,
            license: { enum: [...SOURCE_LICENSES] },
            /** sha256 of the UTF-8 source text: the only text a citation may quote. */
            sha256: hash,
            url: { type: "string", pattern: "^https://[^\\s]{1,300}$" },
          },
        },
      },
      dateRange: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to"],
        properties: { from: date, to: date },
      },
      coverage: {
        type: "array",
        minItems: 1,
        maxItems: 12,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "text"],
          properties: { id, text: { type: "string", minLength: 1, maxLength: 500 } },
        },
      },
      maxClaims: { type: "integer", minimum: 1, maximum: 50 },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  /** report.json. */
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "question", "summary", "claims", "unresolved", "conflicts"],
    properties: {
      type: { const: "fedora.research-report" },
      schemaVersion: { const: "1.0" },
      question: { type: "string", maxLength: 1000 },
      summary: { type: "string", minLength: 1, maxLength: 4000 },
      claims: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["claimId", "text", "material", "coverage", "citations", "confidence"],
          properties: {
            claimId: id,
            text: { type: "string", minLength: 1, maxLength: 2000 },
            /** A material claim must be cited; a non-material one (framing, transitions) may not be. */
            material: { type: "boolean" },
            coverage: { type: "array", maxItems: 12, uniqueItems: true, items: id },
            citations: {
              type: "array",
              maxItems: 8,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["sourceId", "paragraph", "excerpt"],
                properties: {
                  sourceId: id,
                  /** 1-based paragraph number; paragraphs are separated by blank lines. */
                  paragraph: { type: "integer", minimum: 1, maximum: 10000 },
                  excerpt: { type: "string", minLength: 20, maxLength: 600 },
                },
              },
            },
            confidence: { enum: ["high", "medium", "low"] },
          },
        },
      },
      unresolved: {
        type: "array",
        maxItems: 12,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["coverage", "text"],
          properties: { coverage: id, text: { type: "string", minLength: 1, maxLength: 1000 } },
        },
      },
      conflicts: {
        type: "array",
        maxItems: 12,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["claimIds", "note"],
          properties: {
            claimIds: { type: "array", minItems: 1, maxItems: 8, items: id },
            note: { type: "string", minLength: 1, maxLength: 1000 },
          },
        },
      },
    },
  },
  /** sources.json: the texts of the cited sources, each hashing to the agreement's sha256. */
  sourceBundle: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "sources"],
    properties: {
      type: { const: "fedora.source-bundle" },
      schemaVersion: { const: "1.0" },
      sources: {
        type: "array",
        maxItems: 12,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["sourceId", "text"],
          properties: { sourceId: id, text: { type: "string", maxLength: 262144 } },
        },
      },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["claims", "citations", "sourcesCited"],
    properties: {
      claims: { type: "integer", minimum: 0 },
      citations: { type: "integer", minimum: 0 },
      sourcesCited: { type: "integer", minimum: 0 },
    },
  },
  /** What the automated checks established, and what only the human reviewer can. */
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: [
      "claims",
      "materialClaims",
      "citations",
      "sourcesCited",
      "coverageAddressed",
      "coverageUnresolved",
      "conflictsDisclosed",
      "established",
      "notAssessed",
    ],
    properties: {
      claims: { type: "integer", minimum: 0 },
      materialClaims: { type: "integer", minimum: 0 },
      citations: { type: "integer", minimum: 0 },
      sourcesCited: { type: "array", items: id },
      coverageAddressed: { type: "array", items: id },
      coverageUnresolved: { type: "array", items: id },
      conflictsDisclosed: { type: "integer", minimum: 0 },
      established: {
        const: [
          "approved-sources",
          "source-integrity",
          "date-range",
          "verbatim-excerpts",
          "material-claims-cited",
          "coverage-addressed-or-unresolved",
        ],
      },
      notAssessed: {
        const: [
          "whether-excerpts-support-claims",
          "quality-of-conclusions",
          "completeness-beyond-agreed-sources",
        ],
      },
    },
  },
} as const satisfies Record<string, Record<string, unknown>>;
