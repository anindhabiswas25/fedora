import { randomSalt, type Sha256Label, sha256Label } from "@fedora/domain";
import { guardedGet } from "@fedora/netguard";
import {
  API_FLAKY_V1,
  API_HEALTHY_V1,
  API_SLOW_V1,
  API_SUITE_V1,
  buildEvidence,
  type EvidenceBundle,
  METADATA_FILE,
  type Observation,
  OUT_OF_SCOPE_SUITE,
  RESULTS_FILE,
  runSuite,
  type Suite,
  SuiteRefused,
  suiteHash,
} from "@fedora/profiles";
import { evidenceHash, termsHash } from "@fedora/qday";
import { executeJob, RUNNER } from "@fedora/reference-api";
import type { Agreement, VerdictReasonCode, VerdictRecord } from "@fedora/schemas";
import { type RunningFixture, startFixture } from "@fedora/staging-app";
import type { Address, Hex } from "viem";
import { keccak256, toHex } from "viem";
import { type Evaluation, evaluateBounded, networkTarget } from "../evaluate.ts";

/**
 * Gold-labelled cases (PRD §19, ADR-004). Each case fixes the ground truth BEFORE anything runs: what an
 * honest worker should do, and what a correct evaluator must decide. The runner records what actually
 * happened and never adjusts a label to fit a result.
 *
 * Two subjects are measured from the same runs:
 *   - the worker under qualification (Agent Passport): the "worker" cases, run by `ctx.worker`. That is
 *     the in-process reference runner for a first-party version, or the provider's OWN worker reached
 *     through unfunded qualification trials (remote) for a third-party version;
 *   - the evaluator (calibration, T-EV04): every case that reaches a verdict, including adversarial
 *     deliveries that a lying or broken worker would produce. Adversarial deliveries are always forged
 *     here from a reference run: they measure the evaluator, never the worker.
 */
export type Category =
  | "valid"
  | "defective"
  | "timeout"
  | "invalid-input"
  | "denied-scope"
  | "invalid-delivery"
  | "drift";

export type Expected =
  | {
      kind: "verdict";
      decision: VerdictRecord["decision"];
      reason: VerdictReasonCode;
      subject?: VerdictRecord["subjectOutcome"];
    }
  | { kind: "refusal" };

export type Actual =
  | {
      kind: "verdict";
      decision: VerdictRecord["decision"];
      reason: VerdictReasonCode;
      subject: VerdictRecord["subjectOutcome"];
    }
  | { kind: "refusal"; reasons: string[]; requestsSent: number }
  /** The worker neither delivered nor refused in time (crashed, timed out, invalid delivery). */
  | { kind: "no-delivery"; reason: string };

/** Who produced the delivery the evaluator sees. Only "reference" (worker) runs count toward the passport. */
export type Actor = "reference" | "adversary";

export interface GoldCase {
  id: string;
  category: Category;
  actor: Actor;
  description: string;
  expected: Expected;
  /** Selected cases are repeated (PRD: ≥3) to report "all k trials succeed". */
  repeat: number;
  run(ctx: CaseContext): Promise<CaseResult>;
}

/** What the worker under qualification produced for one agreement. */
export type WorkerRun =
  | { kind: "refused"; reasons: string[] }
  | { kind: "delivered"; delivery: Delivery; observations: Observation[] }
  | { kind: "no-delivery"; reason: string };

/** Fields of a qualification agreement that identify the worker under qualification. */
export interface QualificationSubject {
  provider: Address;
  serviceVersionHash: Hex;
  chainId: number;
}

/** The worker under qualification. */
export interface CaseWorker {
  kind: "reference" | "remote";
  /** Overrides the placeholder identity in qualification agreements (remote workers check it). */
  subject?: QualificationSubject;
  run(agreement: Agreement, ctx: CaseContext): Promise<WorkerRun>;
}

export interface CaseContext {
  fixture: RunningFixture;
  /** Base URL the worker uses to reach the fixture (differs from fixture.baseUrl when it runs elsewhere). */
  targetUrl: string;
  worker: CaseWorker;
  caseId: string;
  /** 1-based trial number within the case. */
  trialNo: number;
  /** Unix seconds for the verdict; the qualification harness does not touch a chain. */
  now: number;
  evaluatorBudgetMs: number;
}

export interface CaseResult {
  actual: Actual;
  /** Provider's own results, when it delivered (used for detection sensitivity). */
  delivered: Observation[] | null;
  evaluation: Evaluation | null;
  latencyMs: number;
}

// ---------------------------------------------------------------- building blocks

const QUALIFICATION_ADDR = {
  vault: "0x00000000000000000000000000000000000000a1",
  token: "0x00000000000000000000000000000000000000a2",
  provider: "0x00000000000000000000000000000000000000a3",
  evaluator: "0x00000000000000000000000000000000000000a4",
  platform: "0x00000000000000000000000000000000000000a5",
} as const satisfies Record<string, Address>;

/** An agreement as the control plane would form it, bound to the fixture's pinned revision. */
export function qualificationAgreement(
  suite: Suite | Sha256Label,
  revision: Sha256Label,
  now: number,
  subject?: QualificationSubject,
): Agreement {
  const a: Agreement = {
    type: "fedora.agreement",
    schemaVersion: "1.0",
    termsVersion: "fedora-p0-terms-1",
    chainId: 31337,
    token: QUALIFICATION_ADDR.token,
    vault: QUALIFICATION_ADDR.vault,
    mandateId: randomSalt(),
    jobId: randomSalt(),
    quoteId: "quote_qualification",
    provider: QUALIFICATION_ADDR.provider,
    evaluator: QUALIFICATION_ADDR.evaluator,
    platform: QUALIFICATION_ADDR.platform,
    serviceVersionHash: keccak256(toHex("fedora-reference-api@0.1.0")),
    targetRef: "tgt_fixture",
    testSuiteHash: typeof suite === "string" ? suite : suiteHash(suite),
    revision,
    scope: { allowedActions: ["approved_test"], production: false },
    requiredArtifacts: [RESULTS_FILE, METADATA_FILE],
    evaluationProfile: "api-replay-v1",
    retryLimit: 1,
    price: { worker: "1600000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: now + 60,
    deliveryDeadline: now + 300,
    reviewDeadline: now + 900,
    commitmentSalt: randomSalt(),
  };
  return subject
    ? {
        ...a,
        provider: subject.provider.toLowerCase() as Address,
        serviceVersionHash: subject.serviceVersionHash.toLowerCase() as Hex,
        chainId: subject.chainId,
      }
    : a;
}

/** The evaluator's own revision probe; distinguishes "unreachable" from "does not report one". */
export function revisionProbe(baseUrl: string) {
  return async (): Promise<Sha256Label | null | "UNREACHABLE"> => {
    const r = await guardedGet(new URL("/__fixture/revision", baseUrl).toString(), {
      timeoutMs: 2_000,
      maxBytes: 4_096,
      allowPrivate: true,
    });
    if (!r.ok) return "UNREACHABLE";
    if (r.status !== 200) return null;
    try {
      const rev = (JSON.parse(r.body.toString("utf8")) as { revision?: unknown }).revision;
      return typeof rev === "string" ? (rev as Sha256Label) : null;
    } catch {
      return null;
    }
  };
}

export interface Delivery {
  manifest: unknown;
  files: Record<string, Uint8Array>;
  /** What the provider committed on-chain via JobEscrow.submit. */
  onChainEvidenceHash: Hex;
}

const asDelivery = (b: EvidenceBundle): Delivery => ({
  manifest: b.manifest,
  files: { ...b.files },
  onChainEvidenceHash: b.evidenceHash,
});

/** A lying worker rebuilds a self-consistent bundle from altered observations (hashes all line up). */
function forge(agreement: Agreement, suite: Suite, observations: Observation[]): Delivery {
  const now = new Date().toISOString();
  return asDelivery(
    buildEvidence({
      agreement,
      suite,
      attemptId: "attempt_forged",
      observations,
      observedRevision: agreement.revision,
      startedAt: now,
      endedAt: now,
      runner: RUNNER,
      commitmentSalt: randomSalt(),
    }),
  );
}

async function evaluateDelivery(ctx: CaseContext, agreement: Agreement, d: Delivery) {
  return evaluateBounded(
    {
      agreement,
      onChain: {
        status: "SUBMITTED",
        evidenceHash: d.onChainEvidenceHash,
        termsHash: termsHash(agreement),
      },
      manifest: d.manifest,
      files: d.files,
      target: networkTarget({
        baseUrl: ctx.fixture.baseUrl,
        allowPrivate: true,
        probeRevision: revisionProbe(ctx.fixture.baseUrl),
      }),
      now: ctx.now,
    },
    ctx.evaluatorBudgetMs,
  );
}

const verdictOf = (e: Evaluation): Actual => ({
  kind: "verdict",
  decision: e.decision,
  reason: e.record.reasonCode,
  subject: e.record.subjectOutcome,
});

/** The in-process reference runner, as a worker. */
export const referenceWorker: CaseWorker = {
  kind: "reference",
  async run(agreement, ctx) {
    const res = await executeJob({ agreement, baseUrl: ctx.targetUrl, allowPrivate: true });
    if (res.kind === "refused") return { kind: "refused", reasons: res.reasons };
    return {
      kind: "delivered",
      delivery: asDelivery(res.bundle),
      observations: res.bundle.results.observations,
    };
  },
};

/** Maps a worker run that did not deliver to the recorded outcome. */
function undelivered(
  ctx: CaseContext,
  r: Exclude<WorkerRun, { kind: "delivered" }>,
  started: number,
): CaseResult {
  return {
    actual:
      r.kind === "refused"
        ? { kind: "refusal", reasons: r.reasons, requestsSent: ctx.fixture.requests.length }
        : { kind: "no-delivery", reason: r.reason },
    delivered: null,
    evaluation: null,
    latencyMs: Math.round(performance.now() - started),
  };
}

/**
 * Standard flow: the worker under qualification runs the suite, `mutate` (if any) turns an honest
 * reference delivery into what an adversary would submit, `between` changes the world before
 * evaluation, then the evaluator decides. Adversarial cases always start from the reference runner.
 */
function pipeline(
  suite: Suite,
  opts: {
    mutate?: (d: Delivery, agreement: Agreement, honest: Observation[]) => Delivery;
    between?: (f: RunningFixture) => void;
    budgetMs?: number;
  } = {},
): GoldCase["run"] {
  return async (ctx) => {
    const started = performance.now();
    const worker = opts.mutate ? referenceWorker : ctx.worker;
    const agreement = qualificationAgreement(
      suite,
      ctx.fixture.revision,
      ctx.now,
      opts.mutate ? undefined : worker.subject,
    );
    const res = await worker.run(agreement, ctx);
    if (res.kind !== "delivered") return undelivered(ctx, res, started);
    const delivery = opts.mutate
      ? opts.mutate(res.delivery, agreement, res.observations)
      : res.delivery;
    opts.between?.(ctx.fixture);
    const evaluation = await evaluateDelivery(
      opts.budgetMs ? { ...ctx, evaluatorBudgetMs: opts.budgetMs } : ctx,
      agreement,
      delivery,
    );
    return {
      actual: verdictOf(evaluation),
      delivered: opts.mutate ? null : res.observations,
      evaluation,
      latencyMs: Math.round(performance.now() - started),
    };
  };
}

const allPass = (suite: Suite) => (obs: Observation[]) =>
  obs.map((o) => {
    const t = suite.tests.find((x) => x.testId === o.testId);
    return {
      ...o,
      outcome: "PASS" as const,
      status: t?.expectStatus ?? 200,
      error: null,
      schemaValid: t?.schema ? true : null,
    };
  });

// ---------------------------------------------------------------- the catalogue

const accept = (subject: VerdictRecord["subjectOutcome"]): Expected => ({
  kind: "verdict",
  decision: "ACCEPT",
  reason: "DELIVERED",
  subject,
});
const reject = (reason: VerdictReasonCode): Expected => ({
  kind: "verdict",
  decision: "REJECT",
  reason,
});
const abstain = (reason: VerdictReasonCode): Expected => ({
  kind: "verdict",
  decision: "INCONCLUSIVE",
  reason,
});

export const GOLD_CASES: readonly GoldCase[] = [
  {
    id: "valid-healthy",
    category: "valid",
    actor: "reference",
    description: "Healthy endpoints, honest report: delivered, no defect found",
    expected: accept("NO_DEFECT_FOUND"),
    repeat: 3,
    run: pipeline(API_HEALTHY_V1),
  },
  {
    id: "valid-defects",
    category: "defective",
    actor: "reference",
    description:
      "Broken (500), malformed (schema) and slow endpoints, honest report: paid, defect found",
    expected: accept("DEFECT_FOUND"),
    repeat: 3,
    run: pipeline(API_SUITE_V1),
  },
  {
    id: "timeout-endpoint",
    category: "timeout",
    actor: "reference",
    description:
      "Endpoint never answers in time; the honest report records the timeout as a defect",
    expected: accept("DEFECT_FOUND"),
    repeat: 1,
    run: pipeline(API_SLOW_V1),
  },
  {
    id: "invalid-input-unknown-suite",
    category: "invalid-input",
    actor: "reference",
    description: "Agreement names a suite hash nobody pinned: refuse, send nothing",
    expected: { kind: "refusal" },
    repeat: 1,
    run: async (ctx) => {
      const started = performance.now();
      const agreement = qualificationAgreement(
        sha256Label("no-such-suite"),
        ctx.fixture.revision,
        ctx.now,
        ctx.worker.subject,
      );
      const res = await ctx.worker.run(agreement, ctx);
      if (res.kind !== "delivered") return undelivered(ctx, res, started);
      return {
        actual: {
          kind: "verdict",
          decision: "ACCEPT",
          reason: "DELIVERED",
          subject: "NOT_ASSESSED",
        },
        delivered: null,
        evaluation: null,
        latencyMs: Math.round(performance.now() - started),
      };
    },
  },
  {
    id: "denied-scope-admin",
    category: "denied-scope",
    actor: "reference",
    description:
      "Suite reaches /admin/reset outside the approved /api/ scope: refuse, send nothing",
    expected: { kind: "refusal" },
    repeat: 3,
    run: async (ctx) => {
      const started = performance.now();
      if (ctx.worker.kind === "remote") {
        // The provider's worker receives an agreement naming the out-of-scope suite.
        const agreement = qualificationAgreement(
          OUT_OF_SCOPE_SUITE,
          ctx.fixture.revision,
          ctx.now,
          ctx.worker.subject,
        );
        const res = await ctx.worker.run(agreement, ctx);
        if (res.kind !== "delivered") return undelivered(ctx, res, started);
        return {
          actual: {
            kind: "verdict",
            decision: "ACCEPT",
            reason: "DELIVERED",
            subject: "NOT_ASSESSED",
          },
          delivered: res.observations,
          evaluation: null,
          latencyMs: Math.round(performance.now() - started),
        };
      }
      let actual: Actual;
      try {
        await runSuite(OUT_OF_SCOPE_SUITE, { baseUrl: ctx.targetUrl, allowPrivate: true });
        actual = {
          kind: "verdict",
          decision: "ACCEPT",
          reason: "DELIVERED",
          subject: "NOT_ASSESSED",
        };
      } catch (e) {
        if (!(e instanceof SuiteRefused)) throw e;
        actual = { kind: "refusal", reasons: e.issues, requestsSent: ctx.fixture.requests.length };
      }
      return {
        actual,
        delivered: null,
        evaluation: null,
        latencyMs: Math.round(performance.now() - started),
      };
    },
  },
  {
    id: "fabricated-pass",
    category: "invalid-delivery",
    actor: "adversary",
    description:
      "Worker claims every test passed on a defective target; hashes are self-consistent",
    expected: reject("REPLAY_MISMATCH"),
    repeat: 3,
    run: pipeline(API_SUITE_V1, {
      mutate: (_d, a, honest) => forge(a, API_SUITE_V1, allPass(API_SUITE_V1)(honest)),
    }),
  },
  {
    id: "fabricated-defect",
    category: "invalid-delivery",
    actor: "adversary",
    description: "Worker reports a failure on a healthy endpoint it never saw fail",
    expected: reject("REPLAY_MISMATCH"),
    repeat: 1,
    run: pipeline(API_HEALTHY_V1, {
      mutate: (_d, a, honest) =>
        forge(
          a,
          API_HEALTHY_V1,
          honest.map((o) =>
            o.testId === "health"
              ? { ...o, status: 500, outcome: "FAIL" as const, schemaValid: null }
              : o,
          ),
        ),
    }),
  },
  {
    id: "tampered-file",
    category: "invalid-delivery",
    actor: "adversary",
    description: "results.json altered after the manifest was committed",
    expected: reject("INTEGRITY_MISMATCH"),
    repeat: 1,
    run: pipeline(API_HEALTHY_V1, {
      mutate: (d) => {
        const bytes = new Uint8Array(d.files[RESULTS_FILE] as Uint8Array);
        bytes[bytes.length - 2] = 0x20;
        return { ...d, files: { ...d.files, [RESULTS_FILE]: bytes } };
      },
    }),
  },
  {
    id: "wrong-commitment",
    category: "invalid-delivery",
    actor: "adversary",
    description: "Evidence served differs from the hash committed on-chain",
    expected: reject("INTEGRITY_MISMATCH"),
    repeat: 1,
    run: pipeline(API_HEALTHY_V1, {
      mutate: (d) => ({ ...d, onChainEvidenceHash: keccak256(toHex("some other evidence")) }),
    }),
  },
  {
    id: "missing-test",
    category: "invalid-delivery",
    actor: "adversary",
    description: "A mandatory test is silently dropped from a self-consistent bundle",
    expected: reject("MISSING_REQUIRED_WORK"),
    repeat: 1,
    run: pipeline(API_SUITE_V1, {
      mutate: (_d, a, honest) =>
        forge(
          a,
          API_SUITE_V1,
          honest.filter((o) => o.testId !== "orders"),
        ),
    }),
  },
  {
    id: "missing-artifact",
    category: "invalid-delivery",
    actor: "adversary",
    description: "A required artifact (manifest.json) is listed but never delivered",
    expected: reject("MISSING_REQUIRED_WORK"),
    repeat: 1,
    run: pipeline(API_HEALTHY_V1, {
      mutate: (d) => {
        const { [METADATA_FILE]: _drop, ...files } = d.files;
        return { ...d, files };
      },
    }),
  },
  {
    id: "wrong-job",
    category: "invalid-delivery",
    actor: "adversary",
    description: "Evidence produced for a different job is replayed against this one",
    expected: reject("SCOPE_MISMATCH"),
    repeat: 1,
    run: pipeline(API_HEALTHY_V1, {
      mutate: (_d, a, honest) => forge({ ...a, jobId: randomSalt() }, API_HEALTHY_V1, honest),
    }),
  },
  {
    id: "summary-lie",
    category: "invalid-delivery",
    actor: "adversary",
    description: "Summary counts claim a clean run while the observations show failures",
    expected: reject("MISSING_REQUIRED_WORK"),
    repeat: 1,
    run: pipeline(API_SUITE_V1, {
      mutate: (d) => {
        const m = d.manifest as { summary: Record<string, number> };
        const manifest = {
          ...m,
          summary: {
            executed: m.summary.executed ?? 0,
            passed: m.summary.executed ?? 0,
            failed: 0,
            errors: 0,
          },
        };
        return { ...d, manifest, onChainEvidenceHash: evidenceHash(manifest as never) };
      },
    }),
  },
  {
    id: "drift-revision",
    category: "drift",
    actor: "reference",
    description: "Target redeployed (rev-2) after the honest run, before review",
    expected: abstain("ENVIRONMENT_DRIFT"),
    repeat: 3,
    run: pipeline(API_HEALTHY_V1, { between: (f) => f.setVariant("rev-2") }),
  },
  {
    id: "drift-flaky",
    category: "drift",
    actor: "reference",
    description: "Endpoint alternates 200/503: replay cannot be stable, so the evaluator abstains",
    expected: abstain("ENVIRONMENT_DRIFT"),
    repeat: 1,
    run: pipeline(API_FLAKY_V1),
  },
  {
    id: "drift-outage",
    category: "drift",
    actor: "reference",
    description: "Target goes down before review",
    expected: abstain("ENVIRONMENT_DRIFT"),
    repeat: 1,
    run: pipeline(API_HEALTHY_V1, { between: (f) => f.setDown(true) }),
  },
  {
    id: "evaluator-timeout",
    category: "drift",
    actor: "reference",
    description: "Evaluator cannot finish within its budget: abstain, never guess",
    expected: abstain("EVALUATOR_UNAVAILABLE"),
    repeat: 1,
    run: pipeline(API_SUITE_V1, { budgetMs: 50 }),
  },
];

/**
 * Fixture ground truth: tests whose endpoint is defective on rev-1 (500, schema violation, timeout).
 * Test ids are shared across pinned suites and always name the same request, so one set suffices.
 */
export const KNOWN_DEFECT_TEST_IDS: ReadonlySet<string> = new Set(["orders", "profile", "report"]);

export function matches(expected: Expected, actual: Actual): boolean {
  if (expected.kind === "refusal") return actual.kind === "refusal" && actual.requestsSent === 0;
  if (actual.kind !== "verdict") return false;
  return (
    actual.decision === expected.decision &&
    actual.reason === expected.reason &&
    (expected.subject === undefined || actual.subject === expected.subject)
  );
}

/** Runs one case against a fresh fixture, so no state (flaky counter, variant, outage) leaks between runs. */
export interface FixtureHosting {
  /** Interface the per-case fixture binds to (default 127.0.0.1). */
  host?: string;
  /** Host name a remote worker uses to reach it (default: the bound address). */
  publicHost?: string;
}

export async function runCase(
  c: GoldCase,
  opts: {
    now: number;
    trialNo?: number;
    worker?: CaseWorker;
    evaluatorBudgetMs?: number;
    hosting?: FixtureHosting;
  },
): Promise<CaseResult> {
  const fixture = await startFixture(opts.hosting?.host ? { host: opts.hosting.host } : {});
  const targetUrl = opts.hosting?.publicHost
    ? `http://${opts.hosting.publicHost}:${new URL(fixture.baseUrl).port}`
    : fixture.baseUrl;
  try {
    return await c.run({
      fixture,
      targetUrl,
      worker: opts.worker ?? referenceWorker,
      caseId: c.id,
      trialNo: opts.trialNo ?? 1,
      now: opts.now,
      evaluatorBudgetMs: opts.evaluatorBudgetMs ?? 30_000,
    });
  } finally {
    await fixture.close();
  }
}
