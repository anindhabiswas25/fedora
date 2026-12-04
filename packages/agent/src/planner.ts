import { TEMPLATES } from "./templates.ts";

/**
 * A planner turns a natural-language request into planner output (PRD §15). Its output is UNTRUSTED: it is
 * schema-validated, then every value is resolved and checked by policy outside the planner. A planner gets
 * names and IDs to choose from, never secrets, keys, addresses to pay or tools to call.
 */
export interface PlannerContext {
  templates: { id: string; title: string; description: string }[];
  /** Approved targets of the tenant: what the planner may refer to. */
  targets: { id: string; name: string; baseUrl: string; suites: string[] }[];
}

export interface PlannerUsage {
  inputTokens: number;
  outputTokens: number;
  /** Cost in USD as reported by the model provider, if known. */
  costUsd: number | null;
}

export interface Planner {
  name: string;
  /** Frozen model identifier, or null for the deterministic template planner. */
  model: string | null;
  propose(
    request: string,
    ctx: PlannerContext,
    signal: AbortSignal,
  ): Promise<{ output: unknown; usage?: PlannerUsage }>;
}

const URL_RE = /\bhttps?:\/\/[^\s"'<>`]+/gi;
const BUDGET_RE =
  /(?:\$\s*([0-9]+(?:\.[0-9]{1,6})?))|(?:([0-9]+(?:\.[0-9]{1,6})?)\s*(?:tusd8|tusd|usd|dollars?)\b)/i;

/**
 * The P0 planner: deterministic matching against predefined templates and the approved targets. It never
 * guesses: no template, no target or more than one candidate leads to a clarification question.
 */
export function templatePlanner(): Planner {
  return {
    name: "template",
    model: null,
    async propose(request, ctx) {
      const text = request.toLowerCase();
      const templates = TEMPLATES.filter((t) =>
        t.keywords.some((k) => new RegExp(`\\b${k}\\b`).test(text)),
      );
      if (templates.length !== 1) {
        return {
          output: {
            kind: "clarify",
            question: `Which task should I run? Available: ${ctx.templates.map((t) => `${t.id} (${t.title})`).join(", ")}.`,
          },
        };
      }
      const template = templates[0] as (typeof TEMPLATES)[number];

      // Targets: approved ones mentioned by ID, name or URL, plus any other URL in the request (policy
      // will refuse it; the planner does not decide what is approved).
      const mentioned = new Set<string>();
      for (const t of ctx.targets) {
        if (
          text.includes(t.id.toLowerCase()) ||
          new RegExp(`\\b${escapeRegExp(t.name.toLowerCase())}\\b`).test(text) ||
          text.includes(t.baseUrl.toLowerCase().replace(/\/$/, ""))
        ) {
          mentioned.add(t.id);
        }
      }
      for (const url of request.match(URL_RE) ?? []) {
        const known = ctx.targets.find(
          (t) =>
            t.baseUrl.toLowerCase().replace(/\/$/, "") ===
            url.toLowerCase().replace(/[/.,;:]+$/, ""),
        );
        if (!known) mentioned.add(url.replace(/[.,;:]+$/, ""));
      }
      if (mentioned.size > 1) {
        return {
          output: {
            kind: "clarify",
            question:
              "The request names more than one target. Which single approved target should I test?",
          },
        };
      }
      const target = [...mentioned][0];
      const suites = ctx.targets.find((t) => t.id === target)?.suites ?? [];
      const suite = suites.find((s) => text.includes(s));
      const budget = BUDGET_RE.exec(request);
      const maxTotal = budget ? (budget[1] ?? budget[2]) : undefined;
      return {
        output: {
          kind: "proposal",
          template: template.id,
          ...(target ? { target } : {}),
          ...(suite ? { suite } : {}),
          ...(maxTotal ? { maxTotal } : {}),
        },
      };
    },
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
