/**
 * api-replay-v1 verification for v2 agreements: the same rules as the v1 evaluator (PRD §18, ADR-004),
 * after the generic core has already checked integrity, scope and required artifacts.
 *
 *   results    results.json is well-formed and belongs to this job and suite        → REJECT
 *   coverage   every pinned test observed exactly once; summary counts are true     → REJECT
 *   drift      target reachable and at the agreed revision before and after replay  → INCONCLUSIVE
 *   replay     two independent runs agree; they confirm the provider's report       → INCONCLUSIVE / REJECT
 *
 * A report that finds defects is a delivered job: the defects are the subject outcome, not a rejection.
 */

import type { CheckResult, VerifyContext, VerifyOutcome } from "@fedora/plugin-sdk";
import {
  normalizeObservation,
  type Observation,
  RESULTS_FILE,
  type ResultsDocument,
  resultsIssues,
  type Suite,
  suiteByHash,
  suiteHash,
} from "@fedora/profiles";

export interface TargetAccess {
  /** The target's current revision, "UNREACHABLE", or null when it cannot report one. */
  revision(): Promise<string | null | "UNREACHABLE">;
  /** One independent execution of the suite against the approved target. */
  run(suite: Suite): Promise<Observation[]>;
}

export interface ApiReplayEnvironment {
  target: TargetAccess;
}

export interface ApiReplayInput {
  targetRef: string;
  suiteId: string;
  suiteHash: string;
  revision: string;
}

class Done extends Error {
  readonly outcome: VerifyOutcome;
  constructor(outcome: VerifyOutcome) {
    super(outcome.decision);
    this.outcome = outcome;
  }
}

export async function verifyApiReplay(
  ctx: VerifyContext<ApiReplayEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as ApiReplayInput;
  const checks: CheckResult[] = [];
  const refs = [RESULTS_FILE];
  const pass = (id: string, detail: string) =>
    checks.push({ id, result: "PASS", reasonCode: "OK", evidenceRefs: refs, detail });
  const reject = (id: string, reasonCode: string, detail: string): never => {
    checks.push({ id, result: "FAIL", reasonCode, evidenceRefs: refs, detail });
    throw new Done({ decision: "REJECT", checks, reasonCode });
  };
  const abstain = (id: string, reasonCode: string, detail: string): never => {
    checks.push({ id, result: "UNKNOWN", reasonCode, evidenceRefs: [], detail });
    throw new Done({ decision: "INCONCLUSIVE", checks, reasonCode });
  };

  try {
    // results
    let results: ResultsDocument;
    try {
      results = JSON.parse(Buffer.from(ctx.files.get(RESULTS_FILE) ?? []).toString("utf8"));
    } catch {
      return reject("api.results", "MISSING_REQUIRED_WORK", `${RESULTS_FILE} is not JSON`);
    }
    const shape = resultsIssues(results);
    if (shape.length > 0)
      reject(
        "api.results",
        "MISSING_REQUIRED_WORK",
        `${RESULTS_FILE} is malformed: ${shape.join(", ")}`,
      );
    if (results.jobId !== ctx.agreement.jobId || results.suiteHash !== input.suiteHash)
      reject("api.results", "SCOPE_MISMATCH", `${RESULTS_FILE} belongs to another job or suite`);
    pass("api.results", "results belong to this job and suite");

    // coverage
    const suite = suiteByHash(input.suiteHash);
    if (!suite || suiteHash(suite) !== input.suiteHash)
      abstain(
        "api.coverage",
        "AMBIGUOUS_SCOPE",
        "the agreed suite is not a pinned suite; it cannot be replayed",
      );
    const s = suite as Suite;
    const byId = new Map<string, Observation[]>();
    for (const o of results.observations) byId.set(o.testId, [...(byId.get(o.testId) ?? []), o]);
    const absent = s.tests
      .filter((t) => (byId.get(t.testId)?.length ?? 0) === 0)
      .map((t) => t.testId);
    const dupes = [...byId].filter(([, v]) => v.length > 1).map(([k]) => k);
    const extra = [...byId.keys()].filter((id) => !s.tests.some((t) => t.testId === id));
    const wrong = s.tests
      .filter((t) => byId.get(t.testId)?.some((o) => o.path !== t.path || o.method !== t.method))
      .map((t) => t.testId);
    const counted = { executed: results.observations.length, passed: 0, failed: 0, errors: 0 };
    for (const o of results.observations) {
      if (o.outcome === "PASS") counted.passed++;
      else if (o.outcome === "FAIL") counted.failed++;
      else counted.errors++;
    }
    const summary = ctx.evidence.summary as Record<string, unknown>;
    const problems = [
      absent.length ? `missing tests: ${absent.join(", ")}` : "",
      dupes.length ? `duplicate tests: ${dupes.join(", ")}` : "",
      extra.length ? `tests outside the suite: ${extra.join(", ")}` : "",
      wrong.length ? `request differs from the suite: ${wrong.join(", ")}` : "",
      (Object.keys(counted) as (keyof typeof counted)[]).some((k) => summary[k] !== counted[k])
        ? "summary counts do not match the observations"
        : "",
    ].filter(Boolean);
    if (problems.length > 0) reject("api.coverage", "MISSING_REQUIRED_WORK", problems.join("; "));
    pass("api.coverage", `${s.tests.length} pinned tests observed once each`);

    // drift
    const before = await ctx.environment.target.revision();
    if (before === "UNREACHABLE") abstain("api.drift", "ENVIRONMENT_DRIFT", "target unreachable");
    if (before !== input.revision)
      abstain(
        "api.drift",
        "ENVIRONMENT_DRIFT",
        `target revision ${before ?? "unknown"} differs from the agreed ${input.revision}`,
      );

    // replay
    const run1 = await ctx.environment.target.run(s);
    const run2 = await ctx.environment.target.run(s);
    const after = await ctx.environment.target.revision();
    if (after !== input.revision)
      abstain("api.drift", "ENVIRONMENT_DRIFT", "target revision changed during replay");
    pass("api.drift", `target at agreed revision ${input.revision} before and after replay`);
    if ([...run1, ...run2].some((o) => o.error === "CONNECTION_FAILED"))
      abstain("api.replay", "ENVIRONMENT_DRIFT", "target connection failed during replay");
    const unstable = run1.filter(
      (o, i) => !run2[i] || normalizeObservation(o) !== normalizeObservation(run2[i]),
    );
    if (unstable.length > 0)
      abstain(
        "api.replay",
        "ENVIRONMENT_DRIFT",
        `target is unstable: evaluator runs disagree on ${unstable.map((o) => o.testId).join(", ")}`,
      );
    const contradicted = run1.filter((o) => {
      const reported = byId.get(o.testId)?.[0];
      return !reported || normalizeObservation(reported) !== normalizeObservation(o);
    });
    if (contradicted.length > 0)
      reject(
        "api.replay",
        "REPLAY_MISMATCH",
        `stable replay contradicts the report on ${contradicted.map((o) => o.testId).join(", ")}`,
      );
    pass("api.replay", `${run1.length} tests reproduced exactly in 2 independent runs`);

    const notPassing = run1.filter((o) => o.outcome !== "PASS").map((o) => o.testId);
    return {
      decision: "ACCEPT",
      checks,
      subjectOutcome: {
        result: notPassing.length > 0 ? "DEFECT_FOUND" : "NO_DEFECT_FOUND",
        executed: run1.length,
        notPassing,
      },
    };
  } catch (e) {
    if (e instanceof Done) return e.outcome;
    throw e;
  }
}
