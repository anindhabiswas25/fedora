/**
 * compute-replay-v1 verification, after the generic core (integrity, scope, required artifacts). The
 * evaluator recomputes the reviewed computation from the agreement's committed input and compares:
 *
 *   cr.results   results.json is well-formed                                          → REJECT MALFORMED_OUTPUT
 *   cr.scope     computation, scale and row count are the agreed ones                → REJECT RESULT_MISMATCH
 *   cr.shape     the same columns, groups and counts as the recomputation           → REJECT RESULT_MISMATCH
 *   cr.values    every value within the frozen tolerance (C-01)                      → REJECT RESULT_MISMATCH
 *   cr.summary   the manifest summary and outputHash match                           → REJECT SUMMARY_MISMATCH
 *
 * An input outside the specification is INCONCLUSIVE (INPUT_UNPROCESSABLE).
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import {
  type ComputeInput,
  type ComputeResults,
  InputError,
  RESULTS_FILE,
  runComputation,
  toScaled,
} from "./compute.ts";
import { COMPUTE_SCHEMAS } from "./schemas.ts";

export type ComputeEnvironment = Record<string, never>;

/** Every numeric output as [path, value], in a fixed order. */
function numbers(r: ComputeResults): [string, string | null][] {
  const out: [string, string | null][] = [];
  const res = r.results as Record<string, any>;
  if (res.columns)
    for (const c of Object.keys(res.columns).sort())
      for (const k of ["sum", "min", "max", "mean", "median", "variance", "stddev"])
        out.push([`${c}.${k}`, res.columns[c][k]]);
  if (res.groups)
    for (const g of res.groups)
      for (const c of Object.keys(g.sums).sort()) out.push([`${g.key}.${c}`, g.sums[c]]);
  return out;
}

/** Counts, keys and column names: everything that must match exactly. */
function shape(r: ComputeResults): string {
  const res = r.results as Record<string, any>;
  if (res.columns)
    return canonicalize(
      Object.fromEntries(Object.entries(res.columns).map(([c, s]: [string, any]) => [c, s.count])),
    );
  return canonicalize({
    groups: res.groups.map((g: Group) => [g.key, g.count, Object.keys(g.sums).sort()]),
    skipped: res.skipped,
  });
}
type Group = { key: string; count: number; sums: Record<string, string> };

export async function verifyCompute(
  ctx: VerifyContext<ComputeEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as ComputeInput;
  const tolerance = BigInt(
    (ctx.agreement.acceptance as { toleranceUnits?: number }).toleranceUnits ?? 0,
  );
  let expected: ComputeResults;
  try {
    expected = runComputation(input);
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    return {
      decision: "INCONCLUSIVE",
      reasonCode: "INPUT_UNPROCESSABLE",
      checks: [
        {
          id: "cr.input",
          result: "UNKNOWN",
          reasonCode: "INPUT_UNPROCESSABLE",
          evidenceRefs: [],
          detail: e.message,
        },
      ],
    };
  }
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
  // Bounded before parsing: the verifier runs synchronously and a time budget cannot interrupt it.
  const limit = 4 * canonicalize(expected).length + 65_536;
  let got: ComputeResults | null = null;
  if (bytes.length <= limit) {
    try {
      got = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      got = null;
    }
  }
  const issues =
    got === null ? ["not JSON or too large"] : payloadIssues(COMPUTE_SCHEMAS.output, got);
  add("cr.results", issues.length === 0, "MALFORMED_OUTPUT", issues.join("; "));
  if (issues.length > 0 || got === null)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };

  add(
    "cr.scope",
    got.computation === expected.computation &&
      got.scale === expected.scale &&
      got.inputRows === expected.inputRows,
    "RESULT_MISMATCH",
    "computation, scale or row count differs from the agreement",
  );
  const sameShape = shape(got) === shape(expected);
  add(
    "cr.shape",
    sameShape,
    "RESULT_MISMATCH",
    "columns, groups or counts differ from the recomputation",
  );

  const want = numbers(expected);
  const have = new Map(sameShape ? numbers(got) : []);
  const off: string[] = [];
  const unit = 10n ** BigInt(8 - expected.scale);
  for (const [path, v] of want) {
    const d = have.get(path);
    if (v === null || d === null || d === undefined) {
      if (v !== d) off.push(path);
      continue;
    }
    let diff: bigint;
    try {
      diff = toScaled(d) - toScaled(v);
    } catch {
      off.push(path);
      continue;
    }
    if ((diff < 0n ? -diff : diff) > tolerance * unit) off.push(path);
  }
  add(
    "cr.values",
    sameShape && off.length === 0,
    "RESULT_MISMATCH",
    `outside tolerance: ${off.slice(0, 8).join(", ")}`,
  );

  const outputs = want.length;
  add(
    "cr.summary",
    canonicalize(ctx.evidence.summary) ===
      canonicalize({ computation: expected.computation, inputRows: expected.inputRows, outputs }) &&
      ctx.evidence.outputHash === sha256Label(bytes),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );

  const failed = ["RESULT_MISMATCH", "SUMMARY_MISMATCH"].find((c) =>
    checks.some((k) => k.result === "FAIL" && k.reasonCode === c),
  );
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };
  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      computation: expected.computation,
      inputRows: expected.inputRows,
      outputs,
      resultsHash: sha256Label(canonicalize(expected)),
    },
  };
}
