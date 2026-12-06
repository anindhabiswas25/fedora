/**
 * normalize-dedupe-v1: the evaluator's own implementation of the recipe (data-transform-v1). The reference
 * provider (providers/reference-data-transform, Python) implements the same specification separately; a
 * cross-implementation test runs both on the same datasets. The specification is in the package README.
 *
 * Pure and deterministic: no clock, no randomness, no locale, no network. Inputs that the specification
 * does not define raise InputError, which the verifier reports as INCONCLUSIVE (never a guess).
 */
import { canonicalize } from "@fedora/domain";

export type ColumnType = "string" | "integer" | "decimal" | "date";

export interface RecipeColumn {
  name: string;
  source: string;
  type: ColumnType;
  required: boolean;
  decimals?: number;
  case?: "none" | "lower" | "upper";
}

export interface Recipe {
  id: "normalize-dedupe-v1";
  columns: RecipeColumn[];
  keyColumns: string[];
  dedupe: "keep-first";
  totals: string[];
}

export interface TransformInput {
  dataset: { format: "csv"; content: string };
  recipe: Recipe;
}

export type MappingRow =
  | { input: number; output: number; status: "kept" }
  | { input: number; output: null; status: "duplicate"; duplicateOf: number }
  | {
      input: number;
      output: null;
      status: "invalid";
      column: string | null;
      problem: "missing" | "format" | "field_count";
    };

export interface Report {
  type: "fedora.data-transform-report";
  schemaVersion: "1.0";
  recipe: "normalize-dedupe-v1";
  inputRows: number;
  outputRows: number;
  duplicates: number;
  invalid: number;
  totals: Record<string, string>;
}

export interface TransformResult {
  header: string[];
  rows: string[][];
  csv: string;
  mapping: { type: "fedora.data-transform-mapping"; schemaVersion: "1.0"; rows: MappingRow[] };
  report: Report;
}

export const OUTPUT_FILE = "output.csv";
export const MAPPING_FILE = "mapping.json";
export const REPORT_FILE = "report.json";

/** The input or recipe is outside the specification; nobody can be judged on it. */
export class InputError extends Error {}

/** RFC 4180 records. CRLF and lone CR become LF first; a blank line is not a record. */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const records: string[][] = [];
  let fields: string[] = [];
  let field = "";
  let i = 0;
  let quoted = false;
  let afterQuote = false;
  const endRecord = () => {
    fields.push(field);
    if (!(fields.length === 1 && fields[0] === "")) records.push(fields);
    fields = [];
    field = "";
  };
  while (i < s.length) {
    const c = s[i] as string;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        afterQuote = true;
      } else field += c;
      i++;
      continue;
    }
    if (c === ",") {
      fields.push(field);
      field = "";
      afterQuote = false;
    } else if (c === "\n") {
      endRecord();
      afterQuote = false;
    } else if (afterQuote) {
      throw new InputError("malformed CSV: text after a closing quote");
    } else if (c === '"') {
      if (field !== "") throw new InputError("malformed CSV: quote inside an unquoted field");
      quoted = true;
    } else field += c;
    i++;
  }
  if (quoted) throw new InputError("malformed CSV: unterminated quoted field");
  if (field !== "" || fields.length > 0 || afterQuote) endRecord();
  return records;
}

const trimSpace = (v: string) => v.replace(/^[ \t]+|[ \t]+$/g, "");

const asciiCase = (v: string, mode: RecipeColumn["case"]) =>
  mode === "lower"
    ? v.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32))
    : mode === "upper"
      ? v.replace(/[a-z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 32))
      : v;

/** Spreadsheet formula injection guard: a text cell never starts with = + - @. */
const guard = (v: string) => (/^[=+\-@]/.test(v) ? `'${v}` : v);

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

function normalizeDate(v: string): string | null {
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) ?? /^(\d{4})\/(\d{2})\/(\d{2})$/.exec(v);
  let y: number;
  let mo: number;
  let d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else {
    m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(v);
    if (!m) return null;
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return null;
  const max = mo === 2 && leap(y) ? 29 : (DAYS[mo - 1] as number);
  if (d > max) return null;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Decimal string → integer scaled by 10^places, rounding half away from zero. */
function scaled(v: string, places: number): bigint | null {
  const m = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(v);
  if (!m) return null;
  const frac = m[3] ?? "";
  const kept = (frac + "0".repeat(places)).slice(0, places);
  let mag = BigInt((m[2] as string) + kept);
  if ((frac[places] ?? "0") >= "5") mag += 1n;
  return m[1] === "-" ? -mag : mag;
}

function formatScaled(n: bigint, places: number): string {
  const neg = n < 0n;
  const digits = (neg ? -n : n).toString().padStart(places + 1, "0");
  const body = places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`;
  return neg ? `-${body}` : body;
}

/** One cell. Returns the normalized value, or the problem with it. */
function normalizeCell(
  col: RecipeColumn,
  raw: string,
): { value: string } | { problem: "missing" | "format" } {
  const v = trimSpace(raw);
  if (v === "") return col.required ? { problem: "missing" } : { value: "" };
  switch (col.type) {
    case "string":
      return { value: guard(asciiCase(v.replace(/[ \t]+/g, " "), col.case)) };
    case "integer": {
      if (!/^[+-]?[0-9]+$/.test(v)) return { problem: "format" };
      return { value: BigInt(v).toString() };
    }
    case "decimal": {
      const n = scaled(v, col.decimals as number);
      return n === null
        ? { problem: "format" }
        : { value: formatScaled(n, col.decimals as number) };
    }
    case "date": {
      const d = normalizeDate(v);
      return d === null ? { problem: "format" } : { value: d };
    }
  }
}

function checkRecipe(r: Recipe, header: string[]): void {
  const names = new Set<string>();
  for (const c of r.columns) {
    if (names.has(c.name)) throw new InputError(`column ${c.name} is defined twice`);
    names.add(c.name);
    if (!header.includes(c.source))
      throw new InputError(`source column "${c.source}" is not in the header`);
    if (c.type === "decimal" && c.decimals === undefined)
      throw new InputError(`decimal column ${c.name} needs decimals`);
    if (c.type !== "decimal" && c.decimals !== undefined)
      throw new InputError(`decimals is only for decimal columns (${c.name})`);
    if (c.type !== "string" && c.case !== undefined && c.case !== "none")
      throw new InputError(`case is only for string columns (${c.name})`);
  }
  for (const k of r.keyColumns) {
    const c = r.columns.find((x) => x.name === k);
    if (!c) throw new InputError(`key column ${k} is not defined`);
    if (!c.required) throw new InputError(`key column ${k} must be required`);
  }
  for (const t of r.totals) {
    const c = r.columns.find((x) => x.name === t);
    if (!c || (c.type !== "integer" && c.type !== "decimal"))
      throw new InputError(`total column ${t} must be an integer or decimal column`);
  }
}

/** Totals of the given rows (empty cells skipped); integer as an integer, decimal at its places. */
export function totalsOf(
  recipe: Recipe,
  header: string[],
  rows: string[][],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of recipe.totals) {
    const col = recipe.columns.find((c) => c.name === t) as RecipeColumn;
    const idx = header.indexOf(t);
    const places = col.type === "decimal" ? (col.decimals as number) : 0;
    let sum = 0n;
    for (const r of rows) {
      const v = idx >= 0 ? (r[idx] ?? "") : "";
      if (v === "") continue;
      const n = scaled(v, places);
      if (n === null) throw new InputError(`total column ${t} has a non-number`);
      sum += n;
    }
    out[t] = formatScaled(sum, places);
  }
  return out;
}

const quoteCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

export function toCsv(header: string[], rows: string[][]): string {
  return [header, ...rows].map((r) => `${r.map(quoteCell).join(",")}\n`).join("");
}

export function runRecipe(input: TransformInput): TransformResult {
  const records = parseCsv(input.dataset.content);
  const head = records[0];
  if (!head) throw new InputError("the dataset has no header");
  const header = head.map(trimSpace);
  if (new Set(header).size !== header.length)
    throw new InputError("the header has duplicate names");
  const r = input.recipe;
  checkRecipe(r, header);

  const outHeader = r.columns.map((c) => c.name);
  const keyIdx = r.keyColumns.map((k) => outHeader.indexOf(k));
  const rows: string[][] = [];
  const mapping: MappingRow[] = [];
  const firstByKey = new Map<string, number>();
  let duplicates = 0;
  let invalid = 0;
  records.slice(1).forEach((fields, i) => {
    const n = i + 1;
    if (fields.length !== header.length) {
      invalid++;
      mapping.push({
        input: n,
        output: null,
        status: "invalid",
        column: null,
        problem: "field_count",
      });
      return;
    }
    const values: string[] = [];
    for (const c of r.columns) {
      const cell = normalizeCell(c, fields[header.indexOf(c.source)] as string);
      if ("problem" in cell) {
        invalid++;
        mapping.push({
          input: n,
          output: null,
          status: "invalid",
          column: c.name,
          problem: cell.problem,
        });
        return;
      }
      values.push(cell.value);
    }
    const key = canonicalize(keyIdx.map((k) => values[k]));
    const first = firstByKey.get(key);
    if (first !== undefined) {
      duplicates++;
      mapping.push({ input: n, output: null, status: "duplicate", duplicateOf: first });
      return;
    }
    firstByKey.set(key, n);
    rows.push(values);
    mapping.push({ input: n, output: rows.length, status: "kept" });
  });

  return {
    header: outHeader,
    rows,
    csv: toCsv(outHeader, rows),
    mapping: { type: "fedora.data-transform-mapping", schemaVersion: "1.0", rows: mapping },
    report: {
      type: "fedora.data-transform-report",
      schemaVersion: "1.0",
      recipe: "normalize-dedupe-v1",
      inputRows: records.length - 1,
      outputRows: rows.length,
      duplicates,
      invalid,
      totals: totalsOf(r, outHeader, rows),
    },
  };
}
