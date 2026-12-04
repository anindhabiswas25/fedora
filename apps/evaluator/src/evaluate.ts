import type { Sha256Label } from "@fedora/domain";
import { sha256Label } from "@fedora/domain";
import {
  METADATA_FILE,
  normalizeObservation,
  type Observation,
  RESULTS_FILE,
  type ResultsDocument,
  resultsIssues,
  runSuite,
  type Suite,
  subjectOutcome,
  suiteByHash,
  suiteHash,
} from "@fedora/profiles";
import { evidenceHash, termsHash } from "@fedora/qday";
import {
  type Agreement,
  type EvidenceManifest,
  evidenceSemanticIssues,
  type VerdictReasonCode,
  type VerdictRecord,
  validate,
} from "@fedora/schemas";
import type { Hex } from "viem";

/**
 * Evaluator for api-replay-v1 (PRD §18, ADR-004). Delivery status is kept separate from the subject
 * outcome: ACCEPT means the contracted inspection was delivered, even when the application under test
 * failed. The order is fixed:
 *
 *   1 integrity     manifest hash = on-chain commitment; every file hash and size matches    → REJECT
 *   2 scope         jobId, termsHash, service, suite and revision match the agreement        → REJECT
 *   3 completeness  required artifacts, well-formed results, every test exactly once         → REJECT
 *   4 drift         target reachable and at the agreed revision (before and after replay)   → INCONCLUSIVE
 *   5 replay        two independent evaluator runs; unstable runs                            → INCONCLUSIVE
 *                   stable runs that contradict the provider's report                        → REJECT
 *   otherwise ACCEPT, with the subject outcome taken from the evaluator's own confirmed runs.
 *
 * INCONCLUSIVE never goes on-chain: the job stays SUBMITTED and expires into a refund unless a later,
 * bounded retry reaches a verdict before the review deadline.
 */

export interface TargetAccess {
  /** The target's current revision, or "UNREACHABLE". Null means the target cannot report one. */
  revision(): Promise<Sha256Label | null | "UNREACHABLE">;
  /** One independent execution of the suite against the approved target. */
  run(suite: Suite): Promise<Observation[]>;
}

export interface EvaluationInput {
  agreement: Agreement;
  /** Read from JobEscrow.getJob: the evaluator never trusts the provider for these. */
  onChain: { status: "SUBMITTED"; evidenceHash: Hex; termsHash: Hex };
  /** The evidence manifest exactly as received (untrusted). */
  manifest: unknown;
  /** Files as received (untrusted), by name. */
  files: Record<string, Uint8Array>;
  target: TargetAccess;
  /** Unix seconds. */
  now: number;
  /** Seconds a signed verdict stays valid; capped by the review deadline. */
  verdictTtlSeconds?: number;
}

export interface Evaluation {
  record: VerdictRecord;
  decision: VerdictRecord["decision"];
  /** Evaluator's own confirmed observations, when replay ran. */
  replay: Observation[] | null;
}

type Check = VerdictRecord["checks"][number];

class Stop extends Error {
  readonly decision: "REJECT" | "INCONCLUSIVE";
  readonly reason: VerdictReasonCode;
  constructor(decision: "REJECT" | "INCONCLUSIVE", reason: VerdictReasonCode) {
    super(reason);
    this.decision = decision;
    this.reason = reason;
  }
}

const truncate = (s: string) => (s.length > 1900 ? `${s.slice(0, 1900)}…` : s);

export async function evaluate(input: EvaluationInput): Promise<Evaluation> {
  const a = input.agreement;
  const checks: Check[] = [];
  const pass = (check: Check["check"], detail?: string) =>
    checks.push({ check, result: "pass", ...(detail ? { detail: truncate(detail) } : {}) });
  const fail = (
    check: Check["check"],
    detail: string,
    decision: Stop["decision"],
    reason: VerdictReasonCode,
  ) => {
    checks.push({
      check,
      result: decision === "REJECT" ? "fail" : "inconclusive",
      detail: truncate(detail),
    });
    throw new Stop(decision, reason);
  };

  let replay: Observation[] | null = null;
  let manifestHash: Hex = input.onChain.evidenceHash;
  let decision: VerdictRecord["decision"] = "ACCEPT";
  let reasonCode: VerdictReasonCode = "DELIVERED";

  try {
    // 1. Integrity
    const parsed = validate("evidence-manifest", input.manifest);
    if (!parsed.ok) {
      fail(
        "integrity",
        `evidence manifest is malformed: ${parsed.issues.map((i) => i.path).join(", ")}`,
        "REJECT",
        "INTEGRITY_MISMATCH",
      );
    }
    const m = (parsed as { ok: true; value: EvidenceManifest }).value;
    const semantic = evidenceSemanticIssues(m);
    if (semantic.length > 0) {
      fail(
        "integrity",
        `manifest is inconsistent: ${semantic.map((i) => i.message).join("; ")}`,
        "REJECT",
        "INTEGRITY_MISMATCH",
      );
    }
    manifestHash = evidenceHash(m);
    if (manifestHash !== input.onChain.evidenceHash) {
      fail(
        "integrity",
        "manifest hash differs from the on-chain evidence commitment",
        "REJECT",
        "INTEGRITY_MISMATCH",
      );
    }
    const tampered: string[] = [];
    for (const f of m.files) {
      const bytes = input.files[f.name];
      if (!bytes) continue; // absence is a completeness question
      if (bytes.length !== f.bytes || sha256Label(bytes) !== f.sha256) tampered.push(f.name);
    }
    if (tampered.length > 0) {
      fail(
        "integrity",
        `file bytes differ from the manifest: ${tampered.join(", ")}`,
        "REJECT",
        "INTEGRITY_MISMATCH",
      );
    }
    pass(
      "integrity",
      `evidenceHash ${manifestHash} matches; ${m.files.length} file hashes verified`,
    );

    // 2. Scope
    const th = termsHash(a);
    const scopeIssues: string[] = [];
    if (m.jobId !== a.jobId) scopeIssues.push("jobId");
    if (m.termsHash !== th || input.onChain.termsHash !== th) scopeIssues.push("termsHash");
    if (m.serviceVersionHash !== a.serviceVersionHash) scopeIssues.push("serviceVersionHash");
    if (m.suiteHash !== a.testSuiteHash) scopeIssues.push("suiteHash");
    if (m.revision !== a.revision) scopeIssues.push("revision");
    if (scopeIssues.length > 0) {
      fail(
        "scope",
        `does not match the agreement: ${scopeIssues.join(", ")}`,
        "REJECT",
        "SCOPE_MISMATCH",
      );
    }

    // 3. Completeness (results must parse before scope fields inside them can be checked)
    const missing = a.requiredArtifacts.filter(
      (name) => !input.files[name] || !m.files.some((f) => f.name === name),
    );
    if (missing.length > 0) {
      fail(
        "completeness",
        `required artifacts missing: ${missing.join(", ")}`,
        "REJECT",
        "MISSING_REQUIRED_WORK",
      );
    }
    let results: ResultsDocument;
    try {
      results = JSON.parse(
        Buffer.from(input.files[RESULTS_FILE] as Uint8Array).toString("utf8"),
      ) as ResultsDocument;
    } catch {
      fail("completeness", `${RESULTS_FILE} is not JSON`, "REJECT", "MISSING_REQUIRED_WORK");
    }
    const shape = resultsIssues(results!);
    if (shape.length > 0) {
      fail(
        "completeness",
        `${RESULTS_FILE} is malformed: ${shape.join(", ")}`,
        "REJECT",
        "MISSING_REQUIRED_WORK",
      );
    }
    if (results!.jobId !== a.jobId || results!.suiteHash !== a.testSuiteHash) {
      fail("scope", `${RESULTS_FILE} belongs to another job or suite`, "REJECT", "SCOPE_MISMATCH");
    }
    pass("scope", "jobId, termsHash, service version, suite and revision match the agreement");

    const suite = suiteByHash(a.testSuiteHash);
    if (!suite) {
      fail(
        "completeness",
        "the agreed suite is not a pinned suite; it cannot be replayed",
        "INCONCLUSIVE",
        "AMBIGUOUS_SCOPE",
      );
    }
    const s = suite as Suite;
    if (suiteHash(s) !== a.testSuiteHash) {
      fail("completeness", "pinned suite hash mismatch", "INCONCLUSIVE", "AMBIGUOUS_SCOPE");
    }
    const byId = new Map<string, Observation[]>();
    for (const o of results!.observations) byId.set(o.testId, [...(byId.get(o.testId) ?? []), o]);
    const absent = s.tests
      .filter((t) => (byId.get(t.testId)?.length ?? 0) === 0)
      .map((t) => t.testId);
    const dupes = [...byId].filter(([, v]) => v.length > 1).map(([k]) => k);
    const extra = [...byId.keys()].filter((id) => !s.tests.some((t) => t.testId === id));
    const wrongRequest = s.tests
      .filter((t) => byId.get(t.testId)?.some((o) => o.path !== t.path || o.method !== t.method))
      .map((t) => t.testId);
    const problems = [
      absent.length ? `missing tests: ${absent.join(", ")}` : "",
      dupes.length ? `duplicate tests: ${dupes.join(", ")}` : "",
      extra.length ? `tests outside the suite: ${extra.join(", ")}` : "",
      wrongRequest.length ? `request differs from the suite: ${wrongRequest.join(", ")}` : "",
    ].filter(Boolean);
    const counted = { executed: results!.observations.length, passed: 0, failed: 0, errors: 0 };
    for (const o of results!.observations) {
      if (o.outcome === "PASS") counted.passed++;
      else if (o.outcome === "FAIL") counted.failed++;
      else counted.errors++;
    }
    // Field by field: a manifest read back from jsonb does not keep its key order.
    const summary = m.summary as Record<string, unknown> | undefined;
    if (
      !summary ||
      Object.keys(summary).length !== 4 ||
      (Object.keys(counted) as (keyof typeof counted)[]).some((k) => summary[k] !== counted[k])
    )
      problems.push("summary counts do not match the observations");
    if (problems.length > 0)
      fail("completeness", problems.join("; "), "REJECT", "MISSING_REQUIRED_WORK");
    pass(
      "completeness",
      `${s.tests.length} mandatory tests observed once each; ${METADATA_FILE} present`,
    );

    // 4. Drift (before replay)
    const before = await input.target.revision();
    if (before === "UNREACHABLE")
      fail("drift", "target unreachable", "INCONCLUSIVE", "ENVIRONMENT_DRIFT");
    if (before !== a.revision) {
      fail(
        "drift",
        `target revision ${before ?? "unknown"} differs from the agreed ${a.revision}`,
        "INCONCLUSIVE",
        "ENVIRONMENT_DRIFT",
      );
    }

    // 5. Replay: two independent runs, then compare with the provider's report.
    const run1 = await input.target.run(s);
    const run2 = await input.target.run(s);
    const after = await input.target.revision();
    if (after !== a.revision) {
      fail("drift", "target revision changed during replay", "INCONCLUSIVE", "ENVIRONMENT_DRIFT");
    }
    pass("drift", `target at agreed revision ${a.revision} before and after replay`);
    if (
      run1.some((o) => o.error === "CONNECTION_FAILED") ||
      run2.some((o) => o.error === "CONNECTION_FAILED")
    ) {
      fail("replay", "target connection failed during replay", "INCONCLUSIVE", "ENVIRONMENT_DRIFT");
    }
    const unstable = run1.filter(
      (o, i) => normalizeObservation(o) !== normalizeObservation(run2[i] as Observation),
    );
    if (unstable.length > 0) {
      fail(
        "replay",
        `target is unstable: evaluator runs disagree on ${unstable.map((o) => o.testId).join(", ")}`,
        "INCONCLUSIVE",
        "ENVIRONMENT_DRIFT",
      );
    }
    const contradicted = run1.filter((o) => {
      const reported = byId.get(o.testId)?.[0];
      return !reported || normalizeObservation(reported) !== normalizeObservation(o);
    });
    if (contradicted.length > 0) {
      fail(
        "replay",
        `stable replay contradicts the report on ${contradicted.map((o) => o.testId).join(", ")}`,
        "REJECT",
        "REPLAY_MISMATCH",
      );
    }
    replay = run1;
    pass("replay", `${run1.length} tests reproduced exactly in 2 independent runs`);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    decision = e.decision;
    reasonCode = e.reason;
  }

  const ttl = input.verdictTtlSeconds ?? 300;
  const record: VerdictRecord = {
    type: "fedora.verdict",
    schemaVersion: "1.0",
    jobId: a.jobId,
    termsHash: termsHash(a),
    evidenceHash: input.onChain.evidenceHash,
    profile: "api-replay-v1",
    decision,
    subjectOutcome: decision === "ACCEPT" && replay ? subjectOutcome(replay) : "NOT_ASSESSED",
    reasonCode,
    checks,
    evaluatedAt: new Date(input.now * 1000).toISOString(),
    validUntil: Math.min(input.now + ttl, a.reviewDeadline),
  };
  const valid = validate("verdict", record);
  if (!valid.ok)
    throw new Error(
      `evaluator produced an invalid verdict record: ${JSON.stringify(valid.issues)}`,
    );
  return { record, decision, replay };
}

/**
 * Bounds the whole evaluation in wall-clock time. An evaluator that cannot finish abstains
 * (INCONCLUSIVE / EVALUATOR_UNAVAILABLE); it never guesses. The abandoned evaluation is ignored.
 */
export async function evaluateBounded(
  input: EvaluationInput,
  budgetMs: number,
): Promise<Evaluation> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Evaluation>((resolve) => {
    timer = setTimeout(() => {
      const record: VerdictRecord = {
        type: "fedora.verdict",
        schemaVersion: "1.0",
        jobId: input.agreement.jobId,
        termsHash: termsHash(input.agreement),
        evidenceHash: input.onChain.evidenceHash,
        profile: "api-replay-v1",
        decision: "INCONCLUSIVE",
        subjectOutcome: "NOT_ASSESSED",
        reasonCode: "EVALUATOR_UNAVAILABLE",
        checks: [
          {
            check: "replay",
            result: "inconclusive",
            detail: `evaluation exceeded its ${budgetMs} ms budget`,
          },
        ],
        evaluatedAt: new Date(input.now * 1000).toISOString(),
        validUntil: Math.min(
          input.now + (input.verdictTtlSeconds ?? 300),
          input.agreement.reviewDeadline,
        ),
      };
      resolve({ record, decision: "INCONCLUSIVE", replay: null });
    }, budgetMs);
  });
  try {
    return await Promise.race([evaluate(input), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Target access over the network with the constrained client (PRD §16 execution rules). */
export function networkTarget(opts: {
  baseUrl: string;
  allowPrivate?: boolean;
  probeRevision: () => Promise<Sha256Label | null | "UNREACHABLE">;
}): TargetAccess {
  return {
    revision: opts.probeRevision,
    run: (suite) =>
      runSuite(suite, {
        baseUrl: opts.baseUrl,
        ...(opts.allowPrivate ? { allowPrivate: true } : {}),
      }),
  };
}
