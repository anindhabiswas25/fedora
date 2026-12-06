import { OUTCOMES } from "./monitor.ts";

const path = { type: "string", pattern: "^/[A-Za-z0-9/_.-]{0,200}$" } as const;
const hash = { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } as const;

export const MONITOR_SCHEMAS = {
  input: {
    type: "object",
    additionalProperties: false,
    required: ["targetRef", "checkSet", "checkSetHash", "plannedAt", "windowSeconds"],
    properties: {
      targetRef: { type: "string", pattern: "^tgt_[0-9A-HJKMNP-TV-Z]{26}$" },
      checkSet: {
        type: "object",
        additionalProperties: false,
        required: ["id", "paths", "timeoutMs"],
        properties: {
          id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
          paths: { type: "array", minItems: 1, maxItems: 8, uniqueItems: true, items: path },
          timeoutMs: { type: "integer", minimum: 100, maximum: 10000 },
        },
      },
      checkSetHash: hash,
      plannedAt: { type: "integer", minimum: 0 },
      windowSeconds: { type: "integer", minimum: 30, maximum: 86400 },
    },
  },
  acceptance: { type: "object", additionalProperties: false, properties: {} },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["type", "schemaVersion", "checkSetId", "checkedAt", "observations", "health"],
    properties: {
      type: { const: "fedora.monitor-report" },
      schemaVersion: { const: "1.0" },
      checkSetId: { type: "string", maxLength: 64 },
      checkedAt: { type: "integer", minimum: 0 },
      observations: {
        type: "array",
        maxItems: 8,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["path", "outcome", "status", "latencyMs"],
          properties: {
            path,
            outcome: { enum: [...OUTCOMES] },
            status: { type: ["integer", "null"], minimum: 100, maximum: 599 },
            latencyMs: { type: "integer", minimum: 0, maximum: 600000 },
          },
        },
      },
      health: { enum: ["UP", "DEGRADED", "DOWN"] },
    },
  },
  evidence: {
    type: "object",
    additionalProperties: false,
    required: ["observations", "health"],
    properties: {
      observations: { type: "integer", minimum: 0 },
      health: { enum: ["UP", "DEGRADED", "DOWN"] },
    },
  },
  subjectOutcome: {
    type: "object",
    additionalProperties: false,
    required: ["checkSetId", "health", "checkedAt", "failing", "established", "notAssessed"],
    properties: {
      checkSetId: { type: "string" },
      health: { enum: ["UP", "DEGRADED", "DOWN"] },
      checkedAt: { type: "integer" },
      failing: { type: "array", items: path },
      established: {
        const: ["check-performed-in-window", "consistent-report", "independent-reprobe"],
      },
      notAssessed: { const: ["availability-between-checks", "response-content"] },
    },
  },
} as const;
