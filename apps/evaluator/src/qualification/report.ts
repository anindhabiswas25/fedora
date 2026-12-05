import { canonicalize, type Sha256Label, sha256Label } from "@fedora/domain";
import type { VerdictRecord } from "@fedora/schemas";
import {
  type Actual,
  type CaseWorker,
  type FixtureHosting,
  GOLD_CASES,
  type GoldCase,
  KNOWN_DEFECT_TEST_IDS,
  matches,
  runCase,
} from "./cases.ts";

/**
 * Qualification report (PRD §19): raw counts only. No percentage is computed here; a reader can divide
 * the counts themselves, and the sample size is always next to them. Repeated trials of one case are
 * correlated, so they are reported per case ("all k succeed"), never pooled into a rate.
 */
type Decision = VerdictRecord["decision"];
const DECISIONS: Decision[] = ["ACCEPT", "REJECT", "INCONCLUSIVE"];

export interface CaseRecord {
  id: string;
  category: GoldCase["category"];
  actor: GoldCase["actor"];
  expected: GoldCase["expected"];
  trials: { actual: Actual; correct: boolean; latencyMs: number; detail?: string }[];
  /** True when every trial matched the gold label. */
  allTrialsCorrect: boolean;
  /** True when every trial produced the same outcome (reproducibility, independent of correctness). */
  reproducible: boolean;
}

export interface QualificationReport {
  type: "fedora.qualification-report";
  schemaVersion: "1.0";
  goldCaseSetHash: Sha256Label;
  startedAt: string;
  endedAt: string;
  cases: CaseRecord[];
  evaluator: {
    /** rows = gold decision, columns = evaluator decision, values = trial counts. */
    confusion: Record<Decision, Record<Decision, number>>;
    evaluated: number;
    correct: number;
    falseAccept: number;
    falseReject: number;
    /** Gold ACCEPT or REJECT, evaluator abstained. */
    unwarrantedAbstention: number;
    /** Evaluator INCONCLUSIVE, any gold label. */
    abstentions: number;
    /** Decision right, reason code wrong. */
    wrongReason: number;
  };
  provider: {
    /** Attempts by the worker under qualification that the gold set says should be delivered. */
    eligibleAttempts: number;
    validDeliveries: number;
    refusalCases: number;
    correctRefusals: number;
    knownDefects: number;
    defectsDetected: number;
    falseDefectReports: number;
    latencyMs: { samples: number; p50: number | null; p95: number | null };
    cost: null;
    costNote: string;
  };
  repeated: { caseId: string; k: number; allSucceeded: boolean }[];
}

/** Binds the labels: changing any case's expectation, actor or repeat count changes this hash. */
export function goldCaseSetHash(cases: readonly GoldCase[] = GOLD_CASES): Sha256Label {
  return sha256Label(
    canonicalize(
      cases.map((c) => ({
        id: c.id,
        category: c.category,
        actor: c.actor,
        expected: c.expected,
        repeat: c.repeat,
      })),
    ),
  );
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)] ?? null;
}

const same = (a: Actual, b: Actual) => canonicalize(a) === canonicalize(b);

export async function runQualification(
  opts: {
    cases?: readonly GoldCase[];
    now?: () => number;
    onTrial?: (id: string, i: number, ok: boolean) => void;
    /** The worker under qualification (default: the in-process reference runner). */
    worker?: CaseWorker;
    hosting?: FixtureHosting;
  } = {},
): Promise<QualificationReport> {
  const cases = opts.cases ?? GOLD_CASES;
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const startedAt = new Date().toISOString();
  const confusion = Object.fromEntries(
    DECISIONS.map((g) => [g, Object.fromEntries(DECISIONS.map((a) => [a, 0]))]),
  ) as QualificationReport["evaluator"]["confusion"];
  const ev = {
    evaluated: 0,
    correct: 0,
    falseAccept: 0,
    falseReject: 0,
    unwarrantedAbstention: 0,
    abstentions: 0,
    wrongReason: 0,
  };
  const pv = {
    eligibleAttempts: 0,
    validDeliveries: 0,
    refusalCases: 0,
    correctRefusals: 0,
    knownDefects: 0,
    defectsDetected: 0,
    falseDefectReports: 0,
  };
  const latencies: number[] = [];
  const records: CaseRecord[] = [];

  for (const c of cases) {
    const trials: CaseRecord["trials"] = [];
    for (let i = 0; i < c.repeat; i++) {
      const r = await runCase(c, {
        now: now(),
        trialNo: i + 1,
        ...(opts.worker ? { worker: opts.worker } : {}),
        ...(opts.hosting ? { hosting: opts.hosting } : {}),
      });
      const correct = matches(c.expected, r.actual);
      opts.onTrial?.(c.id, i, correct);
      const failed = r.evaluation?.record.checks.find((x) => x.result !== "pass");
      trials.push({
        actual: r.actual,
        correct,
        latencyMs: r.latencyMs,
        ...(failed?.detail ? { detail: failed.detail } : {}),
      });

      if (c.expected.kind === "verdict") {
        const gold = c.expected.decision;
        const got: Decision | null = r.actual.kind === "verdict" ? r.actual.decision : null;
        if (got) {
          ev.evaluated++;
          confusion[gold][got]++;
          if (got === gold) {
            if (correct) ev.correct++;
            else ev.wrongReason++;
          }
          if (got === "ACCEPT" && gold !== "ACCEPT") ev.falseAccept++;
          if (got === "REJECT" && gold === "ACCEPT") ev.falseReject++;
          if (got === "INCONCLUSIVE") {
            ev.abstentions++;
            if (gold !== "INCONCLUSIVE") ev.unwarrantedAbstention++;
          }
        }
      }

      if (c.actor === "reference") {
        if (c.expected.kind === "refusal") {
          pv.refusalCases++;
          if (correct) pv.correctRefusals++;
        } else if (c.expected.decision === "ACCEPT") {
          pv.eligibleAttempts++;
          if (r.actual.kind === "verdict" && r.actual.decision === "ACCEPT") pv.validDeliveries++;
          latencies.push(r.latencyMs);
        }
        for (const o of r.delivered ?? []) {
          if (KNOWN_DEFECT_TEST_IDS.has(o.testId)) {
            pv.knownDefects++;
            if (o.outcome !== "PASS") pv.defectsDetected++;
          } else if (o.outcome !== "PASS" && o.testId !== "flaky") {
            pv.falseDefectReports++;
          }
        }
      }
    }
    records.push({
      id: c.id,
      category: c.category,
      actor: c.actor,
      expected: c.expected,
      trials,
      allTrialsCorrect: trials.every((t) => t.correct),
      reproducible: trials.every((t) => same(t.actual, (trials[0] as (typeof trials)[0]).actual)),
    });
  }

  latencies.sort((a, b) => a - b);
  return {
    type: "fedora.qualification-report",
    schemaVersion: "1.0",
    goldCaseSetHash: goldCaseSetHash(cases),
    startedAt,
    endedAt: new Date().toISOString(),
    cases: records,
    evaluator: { confusion, ...ev },
    provider: {
      ...pv,
      latencyMs: {
        samples: latencies.length,
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
      },
      cost: null,
      costNote:
        "not measured: qualification trials are unpaid; the per-job price is the quoted fee split",
    },
    repeated: records
      .filter((r) => r.trials.length >= 3)
      .map((r) => ({ caseId: r.id, k: r.trials.length, allSucceeded: r.allTrialsCorrect })),
  };
}
