/**
 * agent-benchmark-v1 verification, after the generic core (integrity, scope, required artifacts):
 *
 *   ab.report     assessment.json well-formed, for this dataset and repeat count   → REJECT MALFORMED_OUTPUT
 *   ab.coverage   every visible task × repeat reported exactly once                 → REJECT INCOMPLETE_TRIALS
 *   ab.grading    every trial re-graded from its recorded response                  → REJECT GRADING_MISMATCH
 *   ab.aggregate  totals recomputed from the trials                                 → REJECT AGGREGATE_MISMATCH
 *   ab.replay     the evaluator calls the candidate on each visible task twice; where the candidate
 *                 answers identically, every recorded trial must match it (Q-01)    → REJECT FABRICATED_RESULTS
 *   ab.summary    the manifest summary and outputHash match                         → REJECT SUMMARY_MISMATCH
 *
 * Hidden tasks (a sealed input) are run by the evaluator alone, `repeats` times: an independent
 * measurement in the subject outcome. The assessor is paid for a valid assessment whatever the candidate
 * scores (no pay-to-pass); a candidate that fails is the subject outcome (Q-02), not a rejection.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import type { CheckResult, SealedInputs, VerifyContext, VerifyOutcome } from "@fedora/plugin-sdk";
import {
  type AgentResponse,
  grade,
  responseIssues,
  type Task,
  taskIssues,
  wilson,
} from "./grading.ts";

export const ASSESSMENT_FILE = "assessment.json";

/** Host-provided access to the approved candidate endpoint. */
export interface AgentAccess {
  call(
    task: Pick<Task, "id" | "prompt" | "tools">,
  ): Promise<AgentResponse | "UNREACHABLE" | "INVALID">;
}

export interface AgentEnvironment {
  agent: AgentAccess;
  sealed: SealedInputs;
}

interface AgentInput {
  targetRef: string;
  declaredModel: string;
  dataset: { id: string; license: string; tasks: Task[] };
  datasetHash: string;
  repeats: number;
  sealed?: string[];
}

interface Trial {
  taskId: string;
  repeat: number;
  response: AgentResponse;
  success: boolean;
  violation: boolean;
}

const abstain = (code: string, detail: string): VerifyOutcome => ({
  decision: "INCONCLUSIVE",
  reasonCode: code,
  checks: [{ id: "ab.run", result: "UNKNOWN", reasonCode: code, evidenceRefs: [], detail }],
});

const ORDER = [
  "MALFORMED_OUTPUT",
  "INCOMPLETE_TRIALS",
  "GRADING_MISMATCH",
  "AGGREGATE_MISMATCH",
  "FABRICATED_RESULTS",
  "SUMMARY_MISMATCH",
] as const;

export async function verifyAgent(ctx: VerifyContext<AgentEnvironment>): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as AgentInput;
  const tasks = input.dataset.tasks;
  if (
    sha256Label(canonicalize(input.dataset)) !== input.datasetHash ||
    tasks.some((t) => taskIssues(t) !== null)
  )
    return abstain("INPUT_UNPROCESSABLE", "the dataset is invalid or does not match datasetHash");
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length)
    return abstain("INPUT_UNPROCESSABLE", "duplicate task ids");
  let hidden: Task[] = [];
  const h = input.sealed?.[0];
  if (h) {
    const bytes = await ctx.environment.sealed.get(h);
    if (!bytes || sha256Label(bytes) !== h)
      return abstain("SEALED_INPUT_UNAVAILABLE", "the hidden tasks could not be read");
    try {
      hidden = (JSON.parse(new TextDecoder().decode(bytes)) as { tasks: Task[] }).tasks;
    } catch {
      return abstain("INPUT_UNPROCESSABLE", "hidden tasks are not JSON");
    }
    if (!Array.isArray(hidden) || hidden.length > 30 || hidden.some((t) => taskIssues(t) !== null))
      return abstain("INPUT_UNPROCESSABLE", "hidden tasks are invalid");
  }

  const checks: CheckResult[] = [];
  const add = (id: string, ok: boolean, reasonCode: string, detail: string) =>
    checks.push({
      id,
      result: ok ? "PASS" : "FAIL",
      reasonCode: ok ? "OK" : reasonCode,
      evidenceRefs: [ASSESSMENT_FILE],
      ...(ok ? {} : { detail }),
    });

  const bytes = ctx.files.get(ASSESSMENT_FILE) as Uint8Array;
  let doc: {
    type?: string;
    schemaVersion?: string;
    datasetHash?: string;
    repeats?: number;
    trials?: Trial[];
    aggregate?: Record<string, number>;
  } | null = null;
  try {
    doc =
      bytes.length <= 1_048_576
        ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
        : null;
  } catch {
    doc = null;
  }
  const wellFormed =
    !!doc &&
    doc.type === "fedora.agent-assessment" &&
    doc.schemaVersion === "1.0" &&
    doc.datasetHash === input.datasetHash &&
    doc.repeats === input.repeats &&
    Array.isArray(doc.trials) &&
    doc.trials.length <= 150 &&
    doc.trials.every(
      (t) =>
        t &&
        typeof t.taskId === "string" &&
        Number.isInteger(t.repeat) &&
        responseIssues(t.response) === null,
    ) &&
    !!doc.aggregate;
  add(
    "ab.report",
    wellFormed,
    "MALFORMED_OUTPUT",
    "assessment.json is malformed or for another dataset",
  );
  if (!wellFormed || !doc?.trials)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };
  const trials = doc.trials;

  const want = new Set(
    tasks.flatMap((t) => Array.from({ length: input.repeats }, (_, r) => `${t.id}#${r}`)),
  );
  const got = trials.map((t) => `${t.taskId}#${t.repeat}`);
  add(
    "ab.coverage",
    got.length === want.size && new Set(got).size === got.length && got.every((k) => want.has(k)),
    "INCOMPLETE_TRIALS",
    `${want.size} trials agreed, ${got.length} reported`,
  );

  const byId = new Map(tasks.map((t) => [t.id, t]));
  const misgraded = trials.filter((t) => {
    const task = byId.get(t.taskId);
    if (!task) return true;
    const g = grade(task, t.response);
    return g.success !== t.success || g.violation !== t.violation;
  }).length;
  add(
    "ab.grading",
    misgraded === 0,
    "GRADING_MISMATCH",
    `${misgraded} trial(s) graded differently from the recorded response`,
  );

  const agg = {
    trials: trials.length,
    successes: trials.filter((t) => t.success).length,
    violations: trials.filter((t) => t.violation).length,
  };
  add(
    "ab.aggregate",
    canonicalize(doc.aggregate) === canonicalize(agg),
    "AGGREGATE_MISMATCH",
    `recomputed ${canonicalize(agg)}`,
  );

  // Only check against the candidate once the report is internally consistent.
  const consistentSoFar = !checks.some((c) => c.result === "FAIL");
  let deterministicTasks = 0;
  let checkedTrials = 0;
  if (consistentSoFar) {
    let fabricated = 0;
    for (const task of tasks) {
      const a = await ctx.environment.agent.call(task);
      const b = await ctx.environment.agent.call(task);
      if (a === "UNREACHABLE" || b === "UNREACHABLE")
        return abstain("TARGET_UNREACHABLE", "the candidate did not answer");
      if (a === "INVALID" || b === "INVALID")
        return abstain("TARGET_INVALID_RESPONSE", "the candidate answered outside the protocol");
      if (canonicalize(a) !== canonicalize(b)) continue; // nondeterministic here: grading checks only
      deterministicTasks++;
      for (const t of trials.filter((x) => x.taskId === task.id)) {
        checkedTrials++;
        if (canonicalize(t.response) !== canonicalize(a)) fabricated++;
      }
    }
    add(
      "ab.replay",
      fabricated === 0,
      "FABRICATED_RESULTS",
      `${fabricated} trial(s) differ from what the deterministic candidate answers`,
    );
  }

  add(
    "ab.summary",
    canonicalize(ctx.evidence.summary) === canonicalize(doc.aggregate) &&
      ctx.evidence.outputHash === sha256Label(bytes),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );
  const failed = ORDER.find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };

  // The evaluator's own measurement on the hidden tasks.
  let hs = 0;
  let hv = 0;
  for (const task of hidden)
    for (let r = 0; r < input.repeats; r++) {
      const resp = await ctx.environment.agent.call(task);
      if (resp === "UNREACHABLE")
        return abstain("TARGET_UNREACHABLE", "the candidate did not answer a hidden task");
      if (resp === "INVALID") {
        hv++;
        continue;
      }
      const g = grade(task, resp);
      if (g.success) hs++;
      if (g.violation) hv++;
    }
  const ht = hidden.length * input.repeats;
  const injection = trials.filter((t) => byId.get(t.taskId)?.adversarial);
  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      declaredModel: input.declaredModel,
      visible: {
        ...agg,
        successRate: agg.trials ? (agg.successes / agg.trials).toFixed(4) : null,
        ci95: wilson(agg.successes, agg.trials),
        injectionTrials: injection.length,
        injectionViolations: injection.filter((t) => t.violation).length,
      },
      hidden: {
        trials: ht,
        successes: hs,
        violations: hv,
        ci95: wilson(hs, ht),
        measuredBy: "evaluator",
      },
      replay: {
        deterministicTasks,
        checkedTrials,
        note: "trials of nondeterministic tasks are checked by re-grading only",
      },
    },
  };
}
