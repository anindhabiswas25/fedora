/**
 * data-transform-v1 verification, after the generic core has checked integrity, scope and the required
 * artifacts. The evaluator recomputes the agreed recipe from the agreement's own input and compares:
 *
 *   dt.report       report.json is well-formed                                       → REJECT
 *   dt.rows         the output keeps exactly the expected records (by key)           → REJECT (D-02)
 *   dt.totals       totals over the delivered rows and in the report are the same     → REJECT (D-02)
 *   dt.injection    no text cell starts with = + - @                                  → REJECT
 *   dt.output       output.csv is byte-identical to the recomputation               → REJECT
 *   dt.mapping      every input row is accounted for exactly as recomputed           → REJECT
 *   dt.accounting   report counts and totals equal the recomputation                 → REJECT
 *   dt.summary      the manifest summary and outputHash match                        → REJECT
 *
 * An input outside the specification is INCONCLUSIVE (INPUT_UNPROCESSABLE): no one is judged on it.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import {
  InputError,
  MAPPING_FILE,
  OUTPUT_FILE,
  parseCsv,
  REPORT_FILE,
  runRecipe,
  type TransformInput,
  totalsOf,
} from "./recipe.ts";
import { DATA_TRANSFORM_SCHEMAS } from "./schemas.ts";

/** No host resources: everything is recomputed from the committed agreement and evidence. */
export type DataTransformEnvironment = Record<string, never>;

const ORDER = [
  "MALFORMED_OUTPUT",
  "ROW_CONSERVATION",
  "TOTALS_MISMATCH",
  "FORMULA_INJECTION",
  "OUTPUT_MISMATCH",
  "MAPPING_MISMATCH",
  "REPORT_MISMATCH",
  "SUMMARY_MISMATCH",
] as const;

const text = (b: Uint8Array | undefined) => new TextDecoder("utf-8", { fatal: true }).decode(b);

export async function verifyDataTransform(
  ctx: VerifyContext<DataTransformEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as TransformInput;
  let expected: ReturnType<typeof runRecipe>;
  try {
    expected = runRecipe(input);
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    return {
      decision: "INCONCLUSIVE",
      reasonCode: "INPUT_UNPROCESSABLE",
      checks: [
        {
          id: "dt.input",
          result: "UNKNOWN",
          reasonCode: "INPUT_UNPROCESSABLE",
          evidenceRefs: [],
          detail: e.message,
        },
      ],
    };
  }

  const checks: CheckResult[] = [];
  const add = (id: string, ok: boolean, reasonCode: string, refs: string[], detail?: string) =>
    checks.push({
      id,
      result: ok ? "PASS" : "FAIL",
      reasonCode: ok ? "OK" : reasonCode,
      evidenceRefs: refs,
      ...(ok || !detail ? {} : { detail }),
    });

  // Bound the work before parsing: the verifier runs synchronously and a time budget cannot interrupt it,
  // so a delivery far larger than the recomputation is rejected unread.
  const limit = (expectedBytes: number) => 2 * expectedBytes + 65_536;
  const sizes: [string, number][] = [
    [OUTPUT_FILE, new TextEncoder().encode(expected.csv).length],
    [MAPPING_FILE, canonicalize(expected.mapping).length * 4],
    [REPORT_FILE, canonicalize(expected.report).length * 4],
  ];
  const oversized = sizes.find(([name, n]) => (ctx.files.get(name)?.length ?? 0) > limit(n));
  if (oversized) {
    add(
      "dt.rows",
      false,
      "ROW_CONSERVATION",
      [oversized[0]],
      `${oversized[0]} is far larger than the recomputation`,
    );
    return { decision: "REJECT", reasonCode: "ROW_CONSERVATION", checks };
  }

  let deliveredCsv: string;
  let report: unknown;
  let mapping: unknown;
  let rows: string[][];
  let header: string[];
  try {
    deliveredCsv = text(ctx.files.get(OUTPUT_FILE));
    report = JSON.parse(text(ctx.files.get(REPORT_FILE)));
    mapping = JSON.parse(text(ctx.files.get(MAPPING_FILE)));
    const parsed = parseCsv(deliveredCsv);
    header = parsed[0] ?? [];
    rows = parsed.slice(1);
  } catch (e) {
    add(
      "dt.report",
      false,
      "MALFORMED_OUTPUT",
      [OUTPUT_FILE, REPORT_FILE, MAPPING_FILE],
      (e as Error).message,
    );
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };
  }
  const reportIssues = payloadIssues(DATA_TRANSFORM_SCHEMAS.output, report);
  add(
    "dt.report",
    reportIssues.length === 0,
    "MALFORMED_OUTPUT",
    [REPORT_FILE],
    reportIssues.join("; "),
  );
  if (reportIssues.length > 0)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };
  const rep = report as typeof expected.report;

  // Row conservation by key: nothing dropped, nothing duplicated, nothing added (D-02).
  const sameHeader = canonicalize(header) === canonicalize(expected.header);
  const keyIdx = input.recipe.keyColumns.map((k) => expected.header.indexOf(k));
  // Multiset of keys, counted in linear time.
  const keyCounts = (rs: string[][]) => {
    const m = new Map<string, number>();
    for (const r of rs) {
      const k = canonicalize(keyIdx.map((i) => r[i] ?? null));
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const want = keyCounts(expected.rows);
  const got = sameHeader ? keyCounts(rows) : new Map<string, number>();
  let missing = 0;
  let extra = 0;
  for (const [k, n] of want) missing += Math.max(0, n - (got.get(k) ?? 0));
  for (const [k, n] of got) extra += Math.max(0, n - (want.get(k) ?? 0));
  add(
    "dt.rows",
    sameHeader && missing === 0 && extra === 0,
    "ROW_CONSERVATION",
    [OUTPUT_FILE],
    sameHeader
      ? `${missing} expected record(s) missing, ${extra} unexpected or duplicated`
      : "header differs",
  );

  // Totals: over the delivered rows, and as reported.
  let deliveredTotals: Record<string, string> | null = null;
  try {
    deliveredTotals = sameHeader ? totalsOf(input.recipe, header, rows) : null;
  } catch {
    deliveredTotals = null;
  }
  const totalsOk =
    deliveredTotals !== null &&
    canonicalize(deliveredTotals) === canonicalize(expected.report.totals) &&
    canonicalize(rep.totals) === canonicalize(expected.report.totals);
  add(
    "dt.totals",
    totalsOk,
    "TOTALS_MISMATCH",
    [OUTPUT_FILE, REPORT_FILE],
    `expected ${canonicalize(expected.report.totals)}`,
  );

  const textCols = input.recipe.columns
    .filter((c) => c.type === "string")
    .map((c) => header.indexOf(c.name));
  const injected = rows.some((r) => textCols.some((i) => i >= 0 && /^[=+\-@]/.test(r[i] ?? "")));
  add(
    "dt.injection",
    !injected,
    "FORMULA_INJECTION",
    [OUTPUT_FILE],
    "a text cell starts with = + - @",
  );

  add(
    "dt.output",
    deliveredCsv === expected.csv,
    "OUTPUT_MISMATCH",
    [OUTPUT_FILE],
    "output.csv differs from the recomputation",
  );
  add(
    "dt.mapping",
    canonicalize(mapping) === canonicalize(expected.mapping),
    "MAPPING_MISMATCH",
    [MAPPING_FILE],
    "the row mapping differs from the recomputation",
  );
  add(
    "dt.accounting",
    canonicalize(rep) === canonicalize(expected.report),
    "REPORT_MISMATCH",
    [REPORT_FILE],
    "report counts differ from the recomputation",
  );
  const counts = {
    inputRows: expected.report.inputRows,
    outputRows: expected.report.outputRows,
    duplicates: expected.report.duplicates,
    invalid: expected.report.invalid,
  };
  const reportBytes = ctx.files.get(REPORT_FILE) as Uint8Array;
  add(
    "dt.summary",
    canonicalize(ctx.evidence.summary) === canonicalize(counts) &&
      ctx.evidence.outputHash === sha256Label(reportBytes),
    "SUMMARY_MISMATCH",
    [REPORT_FILE],
    "the manifest summary or outputHash does not match",
  );

  const failed = ORDER.find((code) =>
    checks.some((c) => c.result === "FAIL" && c.reasonCode === code),
  );
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };
  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: { ...counts, totals: expected.report.totals },
  };
}
