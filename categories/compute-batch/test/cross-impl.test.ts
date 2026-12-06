import { execFile } from "node:child_process";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { describe, expect, it } from "vitest";
import {
  type ComputeInput,
  InputError,
  runComputation,
  SALES_BY_REGION,
  SALES_STATS,
  SENSOR_STATS,
} from "../src/index.ts";

/** The evaluator (TypeScript, BigInt) and the reference provider (Python, Fraction) agree exactly. */
const PY = path.join(import.meta.dirname, "../../../providers/reference-compute/compute.py");

function python(inputs: ComputeInput[]): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const p = execFile("python3", ["-I", PY], { maxBuffer: 64 * 1024 * 1024 }, (err, out) =>
      err ? reject(err) : resolve(JSON.parse(out)),
    );
    p.stdin?.end(JSON.stringify(inputs));
  });
}

const ts = (i: ComputeInput) => {
  try {
    return canonicalize(runComputation(i));
  } catch (e) {
    if (e instanceof InputError) return "unprocessable";
    throw e;
  }
};
const py = (r: any) => (r.unprocessable ? "unprocessable" : canonicalize(r));

function generated(count: number): ComputeInput[] {
  let seed = 0xc0ffee;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  const nums = [
    "0",
    "1",
    "-1",
    "0.5",
    "-0.5",
    "0.00000001",
    "-0.00000005",
    "123456789.12345678",
    "-99.995",
    "2.5",
    "",
    null,
    "7",
  ];
  const keys = ["a", "b", "B", "é", "😀", "z", "", null, "aa"];
  const out: ComputeInput[] = [];
  for (let i = 0; i < count; i++) {
    const rows = Array.from({ length: 1 + Math.floor(rnd() * 25) }, () => ({
      k: pick(keys),
      x: pick(nums),
      y: pick(nums),
    }));
    out.push(
      rnd() < 0.5
        ? {
            computation: "stats-v1",
            scale: Math.floor(rnd() * 9),
            dataset: { rows },
            params: { columns: ["x", "y"] },
          }
        : {
            computation: "group-sum-v1",
            scale: Math.floor(rnd() * 9),
            dataset: { rows },
            params: { groupBy: "k", sum: ["x", "y"] },
          },
    );
  }
  return out;
}

describe("compute-replay-v1: two independent implementations agree", () => {
  it("on the reference datasets, 400 generated ones and unprocessable inputs", async () => {
    const inputs = [SALES_STATS, SALES_BY_REGION, SENSOR_STATS, ...generated(400)];
    inputs.push({ ...SENSOR_STATS, dataset: { rows: [{ t: "1e3", h: "" }] } });
    inputs.push({ ...SENSOR_STATS, dataset: { rows: [{ t: "0.123456789", h: "" }] } });
    const out = await python(inputs);
    inputs.forEach((input, i) => {
      expect(py(out[i]), `input ${i}: ${JSON.stringify(input)}`).toEqual(ts(input));
    });
    expect(out.filter((r: any) => r.unprocessable).length).toBe(2);
  });
});
