/**
 * browser-replay-v1 verification, after the generic core (integrity, scope, required artifacts). The
 * evaluator replays the agreed scenario itself, twice, in fresh browser sessions confined to the target:
 *
 *   br.results   results.json well-formed, for this scenario, every step reported once   → REJECT MALFORMED_OUTPUT
 *   br.drift     target reachable and at the agreed release before and after          → INCONCLUSIVE
 *   br.stable    the two replays agree                                                 → INCONCLUSIVE UNSTABLE_TARGET
 *   br.replay    the provider's steps equal the replay: claimed PASS that fails (Q-01) → REJECT FABRICATED_RESULTS
 *                claimed FAIL that passes → REJECT FALSE_DEFECT; other differences → REJECT RESULTS_MISMATCH
 *   br.summary   the manifest summary and outputHash match                             → REJECT SUMMARY_MISMATCH
 *
 * A report that finds a broken step is a delivered job (Q-02): the defect is the subject outcome.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import {
  RESULTS_FILE,
  type Scenario,
  type StepResult,
  scenarioHash,
  scenarioIssues,
} from "./scenario.ts";
import { BROWSER_SCHEMAS } from "./schemas.ts";

/** Host-provided, confined access to the approved target. */
export interface BrowserAccess {
  /** The target's current release, "UNREACHABLE", or null when it does not report one. */
  revision(): Promise<string | null | "UNREACHABLE">;
  /** One fresh browser session running the scenario. */
  run(scenario: Scenario, viewport: { width: number; height: number }): Promise<StepResult[]>;
}

export interface BrowserEnvironment {
  browser: BrowserAccess;
}

interface BrowserInput {
  targetRef: string;
  revision: string;
  scenario: Scenario;
  scenarioHash: string;
  viewport: { width: number; height: number };
}

const unknown = (code: string, detail: string): VerifyOutcome => ({
  decision: "INCONCLUSIVE",
  reasonCode: code,
  checks: [{ id: "br.drift", result: "UNKNOWN", reasonCode: code, evidenceRefs: [], detail }],
});

export async function verifyBrowser(
  ctx: VerifyContext<BrowserEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as BrowserInput;
  if (
    scenarioHash(input.scenario) !== input.scenarioHash ||
    scenarioIssues(input.scenario).length > 0
  )
    return unknown("INPUT_UNPROCESSABLE", "the scenario is invalid or does not match scenarioHash");
  const checks: CheckResult[] = [];
  const add = (id: string, ok: boolean, reasonCode: string, detail: string) =>
    checks.push({
      id,
      result: ok ? "PASS" : "FAIL",
      reasonCode: ok ? "OK" : reasonCode,
      evidenceRefs: [RESULTS_FILE],
      ...(ok ? {} : { detail }),
    });

  const bytes = ctx.files.get(RESULTS_FILE) as Uint8Array;
  let doc: { scenarioHash: string; steps: StepResult[] } | null = null;
  try {
    doc =
      bytes.length <= 262_144
        ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
        : null;
  } catch {
    doc = null;
  }
  const issues =
    doc === null ? ["not JSON or too large"] : payloadIssues(BROWSER_SCHEMAS.output, doc);
  const complete =
    !!doc &&
    issues.length === 0 &&
    doc.scenarioHash === input.scenarioHash &&
    doc.steps.length === input.scenario.steps.length &&
    doc.steps.every((s, i) => s.index === i && s.op === input.scenario.steps[i]?.op);
  add(
    "br.results",
    complete,
    "MALFORMED_OUTPUT",
    issues.join("; ") || "not a report of every step of this scenario",
  );
  if (!complete || !doc) return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };

  const before = await ctx.environment.browser.revision();
  if (before === "UNREACHABLE") return unknown("TARGET_UNREACHABLE", "the target did not answer");
  if (before !== input.revision)
    return unknown("ENVIRONMENT_DRIFT", `target is at ${before}, agreed ${input.revision}`);
  const first = await ctx.environment.browser.run(input.scenario, input.viewport);
  const second = await ctx.environment.browser.run(input.scenario, input.viewport);
  const after = await ctx.environment.browser.revision();
  if (after !== input.revision)
    return unknown("ENVIRONMENT_DRIFT", "the target changed during the replay");
  if (canonicalize(first) !== canonicalize(second))
    return {
      decision: "INCONCLUSIVE",
      reasonCode: "UNSTABLE_TARGET",
      checks: [
        ...checks,
        {
          id: "br.stable",
          result: "UNKNOWN",
          reasonCode: "UNSTABLE_TARGET",
          evidenceRefs: [],
          detail: "two replays disagree",
        },
      ],
    };

  const claimedPassFails = doc.steps.filter(
    (s, i) => s.outcome === "PASS" && first[i]?.outcome !== "PASS",
  ).length;
  const claimedFailPasses = doc.steps.filter(
    (s, i) => s.outcome !== "PASS" && first[i]?.outcome === "PASS",
  ).length;
  const differ = doc.steps.filter((s, i) => canonicalize(s) !== canonicalize(first[i])).length;
  add(
    "br.fabricated",
    claimedPassFails === 0,
    "FABRICATED_RESULTS",
    `${claimedPassFails} step(s) reported PASS fail on replay`,
  );
  add(
    "br.false-defect",
    claimedFailPasses === 0,
    "FALSE_DEFECT",
    `${claimedFailPasses} step(s) reported failing pass on replay`,
  );
  add("br.replay", differ === 0, "RESULTS_MISMATCH", `${differ} step(s) differ from the replay`);

  const passed = doc.steps.filter((s) => s.outcome === "PASS").length;
  add(
    "br.summary",
    canonicalize(ctx.evidence.summary) ===
      canonicalize({ steps: doc.steps.length, passed, failed: doc.steps.length - passed }) &&
      ctx.evidence.outputHash === sha256Label(bytes),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );
  const failed = [
    "FABRICATED_RESULTS",
    "FALSE_DEFECT",
    "RESULTS_MISMATCH",
    "SUMMARY_MISMATCH",
  ].find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };
  const notPassing = first.filter((s) => s.outcome !== "PASS").map((s) => s.index);
  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      result: notPassing.length ? "DEFECT_FOUND" : "NO_DEFECT_FOUND",
      steps: first.length,
      notPassing,
    },
  };
}
