import { Ajv2020 } from "ajv/dist/2020.js";

/**
 * The only thing a planner (a model or the template matcher) may produce: a task proposal or a request
 * for clarification. It carries no addresses, amounts in base units, provider choices, tool names or
 * approvals. Those come from policy, discovery and the human, never from the planner (PRD §15 AI-01).
 */
export type PlannerOutput = TaskProposal | Clarification;

export interface TaskProposal {
  kind: "proposal";
  /** A predefined template ID (P0: templates only). */
  template: string;
  /** An approved target named by ID (`tgt_…`), exact name or exact base URL. Resolved by policy. */
  target?: string;
  /** Suite ID; required when the target allows more than one suite for the template's profile. */
  suite?: string;
  /** Budget ceiling as a token amount, e.g. "2" or "2.5" tUSD8. Never raises a policy limit. */
  maxTotal?: string;
}

export interface Clarification {
  kind: "clarify";
  question: string;
}

export const PROPOSAL_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "urn:fedora:schema:agent-task-proposal:1",
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "template"],
      properties: {
        kind: { const: "proposal" },
        template: { type: "string", pattern: "^[a-z][a-z0-9-]{0,63}$" },
        target: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          // An ID, a plain name or an http(s) URL: no control characters, quotes or angle brackets.
          pattern: "^[^\\u0000-\\u001f\"'<>`]+$",
        },
        suite: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
        maxTotal: { type: "string", pattern: "^(0|[1-9][0-9]{0,8})(\\.[0-9]{1,6})?$" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["kind", "question"],
      properties: {
        kind: { const: "clarify" },
        question: { type: "string", minLength: 1, maxLength: 500 },
      },
    },
  ],
} as const;

const ajv = new Ajv2020({ strict: true, allErrors: true });
const check = ajv.compile(PROPOSAL_SCHEMA);

export type ProposalCheck = { ok: true; value: PlannerOutput } | { ok: false; issues: string[] };

/** Validates raw planner output. Anything that is not exactly a proposal or a clarification is refused. */
export function validateProposal(raw: unknown): ProposalCheck {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, issues: ["planner output is not JSON"] };
    }
  }
  if (check(value)) return { ok: true, value: value as PlannerOutput };
  const issues = new Set<string>();
  for (const e of check.errors ?? []) {
    if (e.keyword === "additionalProperties") {
      issues.add(`unknown field "${String(e.params.additionalProperty)}"`);
    } else if (e.keyword !== "oneOf" && e.keyword !== "const") {
      issues.add(`${e.instancePath || "(root)"} ${e.message ?? "is invalid"}`);
    }
  }
  if (issues.size === 0) issues.add("output is neither a task proposal nor a clarification");
  return { ok: false, issues: [...issues] };
}
