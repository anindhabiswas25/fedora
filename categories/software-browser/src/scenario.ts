/**
 * browser-replay-v1 scenarios: versioned, data-only steps against data-testid selectors on the approved
 * target. No script, no arbitrary URL: `goto` takes a path on the target's own origin. Values are
 * synthetic (no production credentials).
 */
import { canonicalize, sha256Label } from "@fedora/domain";

export type Step =
  | { op: "goto"; path: string }
  | { op: "fill"; testId: string; value: string }
  | { op: "click"; testId: string }
  | { op: "expectText"; testId: string; equals: string }
  | { op: "expectUrl"; path: string };

export interface Scenario {
  id: string;
  steps: Step[];
}

export type Outcome = "PASS" | "FAIL" | "ERROR" | "SKIPPED";

export interface StepResult {
  index: number;
  op: Step["op"];
  outcome: Outcome;
  observed: { status?: number; text?: string; path?: string } | null;
}

export const RESULTS_FILE = "results.json";

export const scenarioHash = (s: Scenario) => sha256Label(canonicalize(s));

const PATH = /^\/[A-Za-z0-9_./?=&-]{0,200}$/;
const TESTID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Problems with a scenario; empty means it is runnable. */
export function scenarioIssues(s: Scenario): string[] {
  const issues: string[] = [];
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(s.id ?? "")) issues.push("bad scenario id");
  if (!Array.isArray(s.steps) || s.steps.length === 0 || s.steps.length > 40)
    return [...issues, "steps must be 1..40"];
  s.steps.forEach((st, i) => {
    if (st.op === "goto" || st.op === "expectUrl") {
      if (!PATH.test(st.path) || st.path.includes("//") || st.path.includes(".."))
        issues.push(`step ${i}: path must stay on the target`);
    } else if (st.op === "fill" || st.op === "click" || st.op === "expectText") {
      if (!TESTID.test(st.testId)) issues.push(`step ${i}: bad testId`);
      if (st.op === "fill" && (typeof st.value !== "string" || st.value.length > 256))
        issues.push(`step ${i}: bad value`);
      if (st.op === "expectText" && (typeof st.equals !== "string" || st.equals.length > 256))
        issues.push(`step ${i}: bad text`);
    } else issues.push(`step ${i}: unknown op`);
  });
  return issues;
}
