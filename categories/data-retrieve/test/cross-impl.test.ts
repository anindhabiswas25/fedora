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

/**
 * The Python reference retriever and the TypeScript reference deliver the same signed dataset from a real
 * source, and the Python retriever refuses private sources unless a deployment explicitly allows them.
 */
const PY = path.join(import.meta.dirname, "../../../providers/reference-data-retrieve/retrieve.py");
const DEADLINE = 1_800_003_600;
let src: Awaited<ReturnType<typeof startSyntheticSource>>;

beforeAll(async () => {
  src = await startSyntheticSource("acme-prices", `0x${"5a".repeat(32)}`, {
    price: syntheticPrices(DEADLINE),
  });
});
afterAll(async () => {
  await src?.close();
});

const python = (input: ProvenanceInput, allowPrivate = true): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const p = execFile(
      "python3",
      ["-I", PY],
      {
        env: {
          PATH: process.env.PATH ?? "",
          ...(allowPrivate ? { ALLOW_PRIVATE_SOURCES: "1" } : {}),
        },
      },
      (err, out, stderr) => (err ? reject(new Error(stderr)) : resolve(JSON.parse(out))),
    );
    p.stdin?.end(JSON.stringify({ input, deliveryDeadline: DEADLINE }));
  });

const sourceOf = () => [
  { sourceId: "acme-prices", baseUrl: src.url, license: "synthetic", sourceKey: src.address },
];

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
      sources: sourceOf(),
      query: { ...base, ...(filter ? { filter } : {}), maxAgeSeconds, limit },
    };
    const ts = retrieve(input, { "acme-prices": src.records.price as never }, DEADLINE);
    expect(canonicalize(await python(input))).toBe(canonicalize(ts));
  });
});

describe("the reference retriever is SSRF-safe (the source URL comes from the buyer)", () => {
  it("refuses a private source unless the deployment explicitly allows it", async () => {
    const input: ProvenanceInput = {
      sources: sourceOf(),
      query: { recordType: "price", fields: ["sku"], maxAgeSeconds: 86_400, limit: 5 },
    };
    await expect(python(input, false)).rejects.toThrow(/SCHEME_NOT_ALLOWED/);
    const https = {
      ...input,
      sources: [{ ...sourceOf()[0]!, baseUrl: src.url.replace("http:", "https:") }],
    };
    await expect(python(https, false)).rejects.toThrow(/NON_PUBLIC_ADDRESS/);
  });
});
