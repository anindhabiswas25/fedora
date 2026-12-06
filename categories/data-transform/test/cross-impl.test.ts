import { execFile } from "node:child_process";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { describe, expect, it } from "vitest";
import {
  ALL_INVALID,
  CUSTOMERS,
  InputError,
  PRODUCTS,
  runRecipe,
  type TransformInput,
} from "../src/index.ts";

/**
 * The evaluator (TypeScript) and the reference provider (Python) implement normalize-dedupe-v1
 * separately. They must agree byte for byte on every dataset, including generated messy ones, and refuse
 * the same unprocessable inputs.
 */
const PY = path.join(
  import.meta.dirname,
  "../../../providers/reference-data-transform/transform.py",
);

function python(inputs: TransformInput[]): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const p = execFile("python3", ["-I", PY], { maxBuffer: 64 * 1024 * 1024 }, (err, out) =>
      err ? reject(err) : resolve(JSON.parse(out)),
    );
    p.stdin?.end(JSON.stringify(inputs));
  });
}

function ts(input: TransformInput) {
  try {
    const r = runRecipe(input);
    return { csv: r.csv, mapping: canonicalize(r.mapping), report: canonicalize(r.report) };
  } catch (e) {
    if (e instanceof InputError) return "unprocessable";
    throw e;
  }
}

function py(r: any) {
  if (r.unprocessable) return "unprocessable";
  return { csv: r.csv, mapping: canonicalize(r.mapping), report: canonicalize(r.report) };
}

/** Deterministic generator of messy datasets (mulberry32). */
function generated(count: number): TransformInput[] {
  let seed = 0x5eed;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  const ids = ["1", "2", "3", "02", "+3", "-0", "0", "x", "", " 4 ", "99999999999999999999"];
  const texts = [
    "a",
    " B ",
    "Hello  World",
    "=SUM(A1)",
    "+1",
    "-x",
    "@me",
    '"q"',
    "a,b",
    "ÉCOLE",
    "",
    "\tTab",
  ];
  const nums = [
    "1",
    "1.005",
    "-1.5",
    "0.0049",
    "-0.005",
    "12.3456",
    "abc",
    "",
    "+7",
    "1.",
    ".5",
    "100",
  ];
  const dates = [
    "2026-01-31",
    "2024-02-29",
    "2023-02-29",
    "31.12.2026",
    "2026/06/01",
    "2026-06/01",
    "",
    "x",
  ];
  const out: TransformInput[] = [];
  for (let n = 0; n < count; n++) {
    const rows = ["id,name,amount,day,extra"];
    const lines = 1 + Math.floor(rnd() * 12);
    for (let i = 0; i < lines; i++) {
      const cells = [pick(ids), pick(texts), pick(nums), pick(dates), pick(texts)].map((c) =>
        /[",\n]/.test(c) || rnd() < 0.1 ? `"${c.replaceAll('"', '""')}"` : c,
      );
      if (rnd() < 0.05) cells.pop();
      rows.push(cells.join(","));
    }
    const eol = pick(["\n", "\r\n"]);
    out.push({
      dataset: { format: "csv", content: rows.join(eol) + (rnd() < 0.5 ? eol : "") },
      recipe: {
        id: "normalize-dedupe-v1",
        columns: [
          { name: "id", source: "id", type: "integer", required: true },
          {
            name: "name",
            source: "name",
            type: "string",
            required: rnd() < 0.5,
            case: pick(["none", "lower", "upper"] as const),
          },
          {
            name: "amount",
            source: "amount",
            type: "decimal",
            required: rnd() < 0.5,
            decimals: pick([0, 1, 2, 3]),
          },
          { name: "day", source: "day", type: "date", required: rnd() < 0.5 },
        ],
        keyColumns: rnd() < 0.5 ? ["id"] : ["id", "day"].filter((k) => k === "id" || rnd() < 0.5),
        dedupe: "keep-first",
        totals: ["amount", ...(rnd() < 0.3 ? ["id"] : [])],
      },
    });
  }
  // keyColumns must be required: make day required when it is a key.
  for (const i of out)
    if (i.recipe.keyColumns.includes("day")) i.recipe.columns[3]!.required = true;
  return out;
}

describe("normalize-dedupe-v1: two independent implementations agree", () => {
  it("on the reference datasets", async () => {
    const inputs = [CUSTOMERS, PRODUCTS, ALL_INVALID];
    const pyOut = await python(inputs);
    inputs.forEach((input, i) => {
      expect(py(pyOut[i]), `dataset ${i}`).toEqual(ts(input));
    });
    expect(runRecipe(CUSTOMERS).report).toMatchObject({
      inputRows: 9,
      outputRows: 4,
      duplicates: 1,
      invalid: 4,
      totals: { balance: "200.51" },
    });
  });

  it("on 400 generated messy datasets, and on unprocessable inputs", async () => {
    const inputs = generated(400);
    inputs.push(
      { ...PRODUCTS, dataset: { format: "csv", content: 'a,b\n"x,1\n' } },
      { ...PRODUCTS, dataset: { format: "csv", content: "sku,sku\n1,2\n" } },
      { ...PRODUCTS, recipe: { ...PRODUCTS.recipe, keyColumns: ["nope"] } },
    );
    const pyOut = await python(inputs);
    let processed = 0;
    inputs.forEach((input, i) => {
      const t = ts(input);
      if (t !== "unprocessable") processed++;
      expect(py(pyOut[i]), `input ${i}: ${JSON.stringify(input)}`).toEqual(t);
    });
    expect(processed).toBeGreaterThan(300);
  });
});
