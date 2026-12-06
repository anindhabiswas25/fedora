/**
 * monitor-check-v1 verification (operations.monitor), after the generic core:
 *
 *   mc.report    report.json well formed                                       → REJECT MALFORMED_OUTPUT
 *   mc.coverage  exactly the agreed check set: every path once                 → REJECT CHECK_NOT_PERFORMED
 *   mc.window    plannedAt ≤ checkedAt ≤ plannedAt + windowSeconds, not future → REJECT CHECK_NOT_PERFORMED
 *   mc.health    the stated health follows from the observations               → REJECT INCONSISTENT_REPORT
 *   mc.summary   the manifest summary and outputHash match                      → REJECT SUMMARY_MISMATCH
 *   mc.reprobe   the evaluator's own GET of each path gives the same outcome    → INCONCLUSIVE OBSERVATION_DIFFERS
 *
 * An outage the evaluator also sees is a valid, accepted finding (health DOWN or DEGRADED). A report the
 * re-probe contradicts abstains rather than being rejected: the target may have changed between the
 * check and the evaluation. The provider is then not paid, and the vault is refunded at expiry.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import {
  healthOf,
  type MonitorInput,
  type MonitorReport,
  monitorSummaryOf,
  type Outcome,
  REPORT_FILE,
} from "./monitor.ts";
import { MONITOR_SCHEMAS } from "./schemas.ts";

/** Host access to the approved target only: one GET per agreed path, classified. */
export interface MonitorEnvironment {
  monitor: {
    get(path: string, timeoutMs: number): Promise<{ outcome: Outcome; status: number | null }>;
  };
}

const ORDER = [
  "MALFORMED_OUTPUT",
  "CHECK_NOT_PERFORMED",
  "INCONSISTENT_REPORT",
  "SUMMARY_MISMATCH",
] as const;

export async function verifyMonitor(
  ctx: VerifyContext<MonitorEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as MonitorInput;
  const checks: CheckResult[] = [];
  const add = (id: string, result: CheckResult["result"], reasonCode: string, detail: string) =>
    checks.push({
      id,
      result,
      reasonCode: result === "PASS" ? "OK" : reasonCode,
      evidenceRefs: [REPORT_FILE],
      ...(result === "PASS" ? {} : { detail: detail.slice(0, 1900) }),
    });
  const pass = (ok: boolean): CheckResult["result"] => (ok ? "PASS" : "FAIL");

  const bytes = ctx.files.get(REPORT_FILE) as Uint8Array;
  let r: MonitorReport | null = null;
  try {
    r =
      bytes.length <= 65_536
        ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
        : null;
  } catch {
    r = null;
  }
  const issues = r === null ? ["not JSON or too large"] : payloadIssues(MONITOR_SCHEMAS.output, r);
  add("mc.report", pass(issues.length === 0), "MALFORMED_OUTPUT", issues.join("; "));
  if (issues.length > 0 || r === null)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };
  const report = r;

  const want = input.checkSet.paths;
  const got = report.observations.map((o) => o.path);
  const covered =
    report.checkSetId === input.checkSet.id &&
    got.length === want.length &&
    new Set(got).size === got.length &&
    want.every((p) => got.includes(p));
  add(
    "mc.coverage",
    pass(covered),
    "CHECK_NOT_PERFORMED",
    `checked [${got.join(", ")}], agreed [${want.join(", ")}]`,
  );
  const inWindow =
    report.checkedAt >= input.plannedAt &&
    report.checkedAt <= input.plannedAt + input.windowSeconds &&
    report.checkedAt <= ctx.now;
  add(
    "mc.window",
    pass(inWindow),
    "CHECK_NOT_PERFORMED",
    `checkedAt ${report.checkedAt} outside ${input.plannedAt}..${input.plannedAt + input.windowSeconds}`,
  );
  const statusOk = report.observations.every((o) =>
    o.outcome === "OK"
      ? o.status !== null && o.status >= 200 && o.status < 300
      : o.outcome === "HTTP_ERROR"
        ? o.status !== null && (o.status < 200 || o.status >= 300)
        : o.status === null,
  );
  add(
    "mc.health",
    pass(statusOk && report.health === healthOf(report.observations)),
    "INCONSISTENT_REPORT",
    `health ${report.health} does not follow from the observations`,
  );
  add(
    "mc.summary",
    pass(
      canonicalize(ctx.evidence.summary) === canonicalize(monitorSummaryOf(report)) &&
        ctx.evidence.outputHash === sha256Label(bytes),
    ),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );
  const failed = ORDER.find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };

  // Independent re-probe of the approved target (GET only, agreed paths only).
  const differs: string[] = [];
  for (const o of report.observations) {
    const mine = await ctx.environment.monitor.get(o.path, input.checkSet.timeoutMs);
    if (mine.outcome !== o.outcome)
      differs.push(`${o.path}: reported ${o.outcome}, re-probe ${mine.outcome}`);
  }
  add(
    "mc.reprobe",
    differs.length === 0 ? "PASS" : "UNKNOWN",
    "OBSERVATION_DIFFERS",
    differs.join("; "),
  );
  if (differs.length > 0)
    return { decision: "INCONCLUSIVE", reasonCode: "OBSERVATION_DIFFERS", checks };

  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      checkSetId: report.checkSetId,
      health: report.health,
      checkedAt: report.checkedAt,
      failing: report.observations.filter((o) => o.outcome !== "OK").map((o) => o.path),
      established: ["check-performed-in-window", "consistent-report", "independent-reprobe"],
      notAssessed: ["availability-between-checks", "response-content"],
    },
  };
}
