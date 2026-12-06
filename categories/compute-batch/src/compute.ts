/**
 * The reviewed computations of compute-replay-v1, the evaluator's own implementation. The reference
 * provider (providers/reference-compute, Python) implements the same specification (README.md)
 * separately. All arithmetic is exact (integers scaled by 10^8, BigInt); results are rounded once, to the
 * agreed scale, half away from zero. No floating point anywhere, so two correct implementations agree.
 */

export const SCALE_IN = 8;
const TEN = 10n;

export interface StatsParams {
  columns: string[];
}
export interface GroupSumParams {
  groupBy: string;
  sum: string[];
}

export interface ComputeInput {
  computation: "stats-v1" | "group-sum-v1";
  scale: number;
  dataset: { rows: Record<string, string | null>[] };
  params: StatsParams | GroupSumParams;
}

export interface ColumnStats {
  count: number;
  sum: string | null;
  min: string | null;
  max: string | null;
  mean: string | null;
  median: string | null;
  variance: string | null;
  stddev: string | null;
}

export interface Group {
  key: string;
  count: number;
  sums: Record<string, string>;
}

export interface ComputeResults {
  type: "fedora.compute-results";
  schemaVersion: "1.0";
  computation: ComputeInput["computation"];
  scale: number;
  inputRows: number;
  results: { columns: Record<string, ColumnStats> } | { groups: Group[]; skipped: number };
}

export const RESULTS_FILE = "results.json";

/** The input is outside the specification; nobody can be judged on it. */
export class InputError extends Error {}

/** Decimal string (at most 8 places) → integer scaled by 10^8. */
export function toScaled(v: string): bigint {
  const m = /^(-?)([0-9]{1,30})(?:\.([0-9]{1,8}))?$/.exec(v);
  if (!m) throw new InputError(`not a decimal: ${JSON.stringify(v).slice(0, 40)}`);
  const n = BigInt((m[2] as string) + (m[3] ?? "").padEnd(SCALE_IN, "0"));
  return m[1] === "-" ? -n : n;
}

/** p/q (q > 0) rounded to an integer, half away from zero. */
function roundDiv(p: bigint, q: bigint): bigint {
  const neg = p < 0n;
  const a = neg ? -p : p;
  const r = (2n * a + q) / (2n * q);
  return neg ? -r : r;
}

/** An integer at `scale` places → decimal string (zero unsigned). */
export function fmt(n: bigint, scale: number): string {
  const neg = n < 0n;
  const d = (neg ? -n : n).toString().padStart(scale + 1, "0");
  const body = scale === 0 ? d : `${d.slice(0, -scale)}.${d.slice(-scale)}`;
  return neg ? `-${body}` : body;
}

/** A value scaled by 10^8 → `scale` places. */
const at = (x: bigint, scale: number) =>
  fmt(roundDiv(x * TEN ** BigInt(scale), TEN ** BigInt(SCALE_IN)), scale);

function isqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

function valuesOf(rows: ComputeInput["dataset"]["rows"], col: string): bigint[] {
  const out: bigint[] = [];
  for (const r of rows) {
    const v = r[col];
    if (v === null || v === undefined || v === "") continue;
    out.push(toScaled(v));
  }
  return out;
}

function stats(xs: bigint[], scale: number): ColumnStats {
  const n = BigInt(xs.length);
  if (xs.length === 0)
    return {
      count: 0,
      sum: null,
      min: null,
      max: null,
      mean: null,
      median: null,
      variance: null,
      stddev: null,
    };
  const s = 10n ** BigInt(scale);
  const unit = 10n ** BigInt(SCALE_IN);
  const sum = xs.reduce((a, b) => a + b, 0n);
  const sq = xs.reduce((a, b) => a + b * b, 0n);
  const sorted = [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = xs.length >> 1;
  const medianNum =
    xs.length % 2
      ? (sorted[mid] as bigint) * 2n
      : (sorted[mid - 1] as bigint) + (sorted[mid] as bigint);
  // Population variance = (nΣx² − (Σx)²) / n², in units of 10^-16.
  const varNum = n * sq - sum * sum;
  const varDen = n * n * unit * unit;
  return {
    count: xs.length,
    sum: at(sum, scale),
    min: at(sorted[0] as bigint, scale),
    max: at(sorted[sorted.length - 1] as bigint, scale),
    mean: fmt(roundDiv(sum * s, n * unit), scale),
    median: fmt(roundDiv(medianNum * s, 2n * unit), scale),
    variance: fmt(roundDiv(varNum * s, varDen), scale),
    // Standard deviation: floor(sqrt(variance)) at `scale` places, exactly.
    stddev: fmt(isqrt((varNum * s * s) / varDen), scale),
  };
}

/** UTF-8 byte order (= code point order), the same in every language. */
const byUtf8 = (a: string, b: string) =>
  Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

export function runComputation(input: ComputeInput): ComputeResults {
  const { rows } = input.dataset;
  const scale = input.scale;
  if (!Number.isInteger(scale) || scale < 0 || scale > 8)
    throw new InputError("scale must be 0..8");
  let results: ComputeResults["results"];
  if (input.computation === "stats-v1") {
    const p = input.params as StatsParams;
    if (!Array.isArray(p.columns) || p.columns.length === 0)
      throw new InputError("stats-v1 needs columns");
    const columns: Record<string, ColumnStats> = {};
    for (const c of p.columns) columns[c] = stats(valuesOf(rows, c), scale);
    results = { columns };
  } else if (input.computation === "group-sum-v1") {
    const p = input.params as GroupSumParams;
    if (typeof p.groupBy !== "string" || !Array.isArray(p.sum) || p.sum.length === 0)
      throw new InputError("group-sum-v1 needs groupBy and sum");
    const groups = new Map<string, { count: number; sums: Map<string, bigint> }>();
    let skipped = 0;
    for (const r of rows) {
      const k = r[p.groupBy];
      if (k === null || k === undefined || k === "") {
        skipped++;
        continue;
      }
      const g = groups.get(k) ?? { count: 0, sums: new Map(p.sum.map((c) => [c, 0n])) };
      g.count++;
      for (const c of p.sum) {
        const v = r[c];
        if (v !== null && v !== undefined && v !== "")
          g.sums.set(c, (g.sums.get(c) as bigint) + toScaled(v));
      }
      groups.set(k, g);
    }
    results = {
      groups: [...groups.keys()].sort(byUtf8).map((key) => {
        const g = groups.get(key) as { count: number; sums: Map<string, bigint> };
        return {
          key,
          count: g.count,
          sums: Object.fromEntries(p.sum.map((c) => [c, at(g.sums.get(c) as bigint, scale)])),
        };
      }),
      skipped,
    };
  } else {
    throw new InputError("unknown computation");
  }
  return {
    type: "fedora.compute-results",
    schemaVersion: "1.0",
    computation: input.computation,
    scale,
    inputRows: rows.length,
    results,
  };
}
