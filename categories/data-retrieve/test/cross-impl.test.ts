import { execFile } from "node:child_process";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EU_PRICES,
  type ProvenanceInput,
  retrieve,
  startSyntheticSource,
  syntheticPrices,
} from "../src/index.ts";

/** The Python reference retriever and the TypeScript reference deliver the same dataset from a real source. */
const PY = path.join(import.meta.dirname, "../../../providers/reference-data-retrieve/retrieve.py");
const DEADLINE = 1_800_003_600;
let src: Awaited<ReturnType<typeof startSyntheticSource>>;

beforeAll(async () => {
  src = await startSyntheticSource({ price: syntheticPrices(DEADLINE) });
});
afterAll(async () => {
  await src?.close();
});

const python = (input: ProvenanceInput): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const p = execFile("python3", ["-I", PY], (err, out) =>
      err ? reject(err) : resolve(JSON.parse(out)),
    );
    p.stdin?.end(JSON.stringify({ input, deliveryDeadline: DEADLINE }));
  });

describe("data-provenance-v1: two reference retrievers agree", () => {
  it.each([
    ["EU filter", { region: "eu" }, 86_400, 50],
    ["no filter", undefined, 86_400, 50],
    ["limit 2", undefined, 86_400, 2],
    ["very fresh only", undefined, 1_000, 50],
    ["everything", undefined, 1_000_000, 50],
  ])("%s", async (_label, filter, maxAgeSeconds, limit) => {
    const { filter: _omit, ...base } = EU_PRICES.query;
    const input: ProvenanceInput = {
      ...EU_PRICES,
      sources: [{ sourceId: "acme-prices", baseUrl: src.url, license: "synthetic" }],
      query: { ...base, ...(filter ? { filter } : {}), maxAgeSeconds, limit },
    };
    const ts = retrieve(
      input,
      { "acme-prices": [...src.records.price!].sort((a, b) => (a.id < b.id ? -1 : 1)) },
      DEADLINE,
    );
    expect(canonicalize(await python(input))).toBe(canonicalize(ts));
  });
});
