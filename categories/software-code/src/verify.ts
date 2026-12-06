/**
 * code-test-v1 verification, after the generic core (integrity, scope, required artifacts). The evaluator
 * runs every case itself, in the sandbox (ADR-011), one container per case, twice:
 *
 *   cc.report    report.json (and patch.json for a repair) well-formed               → REJECT MALFORMED_OUTPUT
 *   cc.base      the work is on the agreed base commit                               → REJECT WRONG_BASE
 *   cc.scope     a repair changes only allowed files                                 → REJECT UNAUTHORIZED_CHANGE
 *   cc.claims    the provider's visible results equal the evaluator's (Q-01)         → REJECT FABRICATED_RESULTS
 *   cc.repair    a repair passes every visible AND hidden case (Q-03)                → REJECT REPAIR_FAILED
 *   cc.summary   the manifest summary and outputHash match                           → REJECT SUMMARY_MISMATCH
 *
 * INCONCLUSIVE: an input outside the specification, a missing sealed input, no sandbox, or results that
 * differ between the two runs (nondeterministic). An inspection that finds failing cases is a valid
 * delivery (Q-02): the failures are the subject outcome.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import type { CheckResult, SealedInputs, VerifyContext, VerifyOutcome } from "@fedora/plugin-sdk";
import { caseIssues, observed, STUB, STUB_FILE, sameOutcome, type TestCase } from "./harness.ts";

export const REPORT_FILE = "report.json";
export const PATCH_FILE = "patch.json";

export interface SandboxRun {
  exitCode: number | null;
  stdout: string;
  timedOut: boolean;
  runtime: "runsc" | "runc";
}

export interface CodeEnvironment {
  /** Host-provided sandbox (ADR-011); null when this host has none. */
  sandbox: { run(files: Record<string, string>, command: string[]): Promise<SandboxRun> } | null;
  sealed: SealedInputs;
}

interface CodeInput {
  mode: "repair" | "inspect";
  repository: { files: Record<string, string> };
  baseHash: string;
  allowedFiles?: string[];
  tests: string;
  sealed?: string[];
}

const ORDER = [
  "MALFORMED_OUTPUT",
  "WRONG_BASE",
  "UNAUTHORIZED_CHANGE",
  "FABRICATED_RESULTS",
  "REPAIR_FAILED",
  "SUMMARY_MISMATCH",
] as const;

const inconclusive = (code: string, detail: string): VerifyOutcome => ({
  decision: "INCONCLUSIVE",
  reasonCode: code,
  checks: [{ id: "cc.run", result: "UNKNOWN", reasonCode: code, evidenceRefs: [], detail }],
});

function casesOf(text: string | undefined): TestCase[] | string {
  try {
    const doc = JSON.parse(text ?? "") as { cases?: unknown };
    if (!Array.isArray(doc.cases) || doc.cases.length === 0 || doc.cases.length > 32)
      return "cases must be 1..32";
    for (const c of doc.cases) {
      const issue = caseIssues(c);
      if (issue) return issue;
    }
    const ids = doc.cases.map((c) => (c as TestCase).id);
    if (new Set(ids).size !== ids.length) return "duplicate case ids";
    return doc.cases as TestCase[];
  } catch {
    return "not JSON";
  }
}

const parse = (b: Uint8Array | undefined): unknown => {
  if (!b || b.length > 262_144) return null;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(b));
  } catch {
    return null;
  }
};

/** Runs every case once (in parallel, four at a time); returns the outcome per case id. */
async function runAll(env: CodeEnvironment, files: Record<string, string>, cases: TestCase[]) {
  const sandbox = env.sandbox as NonNullable<CodeEnvironment["sandbox"]>;
  const out = new Map<string, unknown>();
  let runtime: "runsc" | "runc" = "runsc";
  for (let i = 0; i < cases.length; i += 4) {
    await Promise.all(
      cases.slice(i, i + 4).map(async (c) => {
        const r = await sandbox.run(files, ["python3", STUB_FILE, c.call, JSON.stringify(c.args)]);
        runtime = r.runtime;
        out.set(c.id, r.timedOut ? { error: "timeout" } : observed(r.stdout));
      }),
    );
  }
  return { out, runtime };
}

export async function verifyCode(ctx: VerifyContext<CodeEnvironment>): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as CodeInput;
  const files = input.repository.files;
  if (sha256Label(canonicalize(files)) !== input.baseHash)
    return inconclusive("INPUT_UNPROCESSABLE", "baseHash does not match the repository snapshot");
  const visible = casesOf(files[input.tests]);
  if (typeof visible === "string")
    return inconclusive("INPUT_UNPROCESSABLE", `visible cases: ${visible}`);
  let hidden: TestCase[] = [];
  const sealedHash = input.sealed?.[0];
  if (sealedHash) {
    const bytes = await ctx.environment.sealed.get(sealedHash);
    if (!bytes || sha256Label(bytes) !== sealedHash)
      return inconclusive("SEALED_INPUT_UNAVAILABLE", "the hidden cases could not be read");
    const h = casesOf(new TextDecoder().decode(bytes));
    if (typeof h === "string") return inconclusive("INPUT_UNPROCESSABLE", `hidden cases: ${h}`);
    hidden = h;
  }

  const checks: CheckResult[] = [];
  const add = (id: string, ok: boolean, reasonCode: string, refs: string[], detail: string) =>
    checks.push({
      id,
      result: ok ? "PASS" : "FAIL",
      reasonCode: ok ? "OK" : reasonCode,
      evidenceRefs: refs,
      ...(ok ? {} : { detail }),
    });
  const reject = (code: string): VerifyOutcome => ({
    decision: "REJECT",
    reasonCode: code,
    checks,
  });

  const report = parse(ctx.files.get(REPORT_FILE)) as {
    type?: string;
    schemaVersion?: string;
    mode?: string;
    baseHash?: string;
    results?: Record<string, string>;
  } | null;
  const patch =
    input.mode === "repair"
      ? (parse(ctx.files.get(PATCH_FILE)) as {
          type?: string;
          baseHash?: string;
          changes?: { path: string; content: string }[];
        } | null)
      : null;
  const reportOk =
    !!report &&
    report.type === "fedora.code-report" &&
    report.schemaVersion === "1.0" &&
    report.mode === input.mode &&
    typeof report.results === "object" &&
    report.results !== null &&
    Object.values(report.results).every((v) => v === "pass" || v === "fail");
  const patchOk =
    input.mode === "inspect" ||
    (!!patch &&
      patch.type === "fedora.code-patch" &&
      Array.isArray(patch.changes) &&
      patch.changes.length <= 16 &&
      patch.changes.every(
        (c) =>
          typeof c?.path === "string" &&
          typeof c?.content === "string" &&
          c.content.length <= 32_768,
      ));
  add(
    "cc.report",
    reportOk && patchOk,
    "MALFORMED_OUTPUT",
    [REPORT_FILE],
    "report.json or patch.json is malformed",
  );
  if (!reportOk || !patchOk) return reject("MALFORMED_OUTPUT");
  const claimed = report.results as Record<string, "pass" | "fail">;

  const onBase =
    report.baseHash === input.baseHash &&
    (input.mode === "inspect" || patch?.baseHash === input.baseHash);
  add("cc.base", onBase, "WRONG_BASE", [REPORT_FILE], "the work is not based on the agreed commit");
  if (!onBase) return reject("WRONG_BASE");

  let tree = files;
  if (input.mode === "repair") {
    const allowed = new Set(input.allowedFiles ?? []);
    const bad = (patch?.changes ?? []).filter(
      (c) => !allowed.has(c.path) || c.path === input.tests,
    );
    add(
      "cc.scope",
      bad.length === 0,
      "UNAUTHORIZED_CHANGE",
      [PATCH_FILE],
      `changes outside allowedFiles: ${bad.map((c) => c.path).join(", ")}`,
    );
    if (bad.length > 0) return reject("UNAUTHORIZED_CHANGE");
    tree = {
      ...files,
      ...Object.fromEntries((patch?.changes ?? []).map((c) => [c.path, c.content])),
    };
  }
  if (!ctx.environment.sandbox)
    return inconclusive("SANDBOX_UNAVAILABLE", "this evaluator has no code sandbox");

  // Twice, from scratch: results that differ between runs are not a basis for a verdict.
  const runFiles = { ...tree, [STUB_FILE]: STUB };
  const all = [...visible, ...hidden];
  let first: Awaited<ReturnType<typeof runAll>>;
  let second: Awaited<ReturnType<typeof runAll>>;
  try {
    first = await runAll(ctx.environment, runFiles, all);
    second = await runAll(ctx.environment, runFiles, all);
  } catch (e) {
    return inconclusive("SANDBOX_UNAVAILABLE", (e as Error).message.slice(0, 200));
  }
  const unstable = all.filter(
    (c) => canonicalize(first.out.get(c.id)) !== canonicalize(second.out.get(c.id)),
  );
  if (unstable.length > 0)
    return inconclusive(
      "NONDETERMINISTIC",
      `cases differ between runs: ${unstable.map((c) => c.id).join(", ")}`,
    );
  const passed = (c: TestCase) => sameOutcome(first.out.get(c.id), c.expect);

  const mine = Object.fromEntries(visible.map((c) => [c.id, passed(c) ? "pass" : "fail"]));
  add(
    "cc.claims",
    canonicalize(claimed) === canonicalize(mine),
    "FABRICATED_RESULTS",
    [REPORT_FILE],
    "the reported visible results differ from the evaluator's own run",
  );
  const failing = all.filter((c) => !passed(c)).map((c) => c.id);
  const hiddenFailing = hidden.filter((c) => !passed(c)).length;
  if (input.mode === "repair")
    add(
      "cc.repair",
      failing.length === 0,
      "REPAIR_FAILED",
      [PATCH_FILE],
      `${failing.length} case(s) fail, ${hiddenFailing} of them hidden`,
    );

  const claimedPass = Object.values(claimed).filter((v) => v === "pass").length;
  add(
    "cc.summary",
    canonicalize(ctx.evidence.summary) ===
      canonicalize({
        mode: input.mode,
        cases: Object.keys(claimed).length,
        passed: claimedPass,
      }) && ctx.evidence.outputHash === sha256Label(ctx.files.get(REPORT_FILE) as Uint8Array),
    "SUMMARY_MISMATCH",
    [REPORT_FILE],
    "the manifest summary or outputHash does not match the report",
  );

  const failed = ORDER.find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return reject(failed);
  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      mode: input.mode,
      visible: { passed: visible.filter(passed).length, total: visible.length },
      hidden: { passed: hidden.filter(passed).length, total: hidden.length },
      // For an inspection, only visible failures are reported: hidden cases stay hidden.
      failing: input.mode === "inspect" ? visible.filter((c) => !passed(c)).map((c) => c.id) : [],
      runtime: first.runtime,
    },
  };
}
