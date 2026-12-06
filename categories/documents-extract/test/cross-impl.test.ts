import { execFile } from "node:child_process";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { describe, expect, it } from "vitest";
import {
  type ExtractionInput,
  extractionInput,
  generatedInvoices,
  honestExtraction,
  INVOICES,
} from "../src/index.ts";

/**
 * The evaluator's parser (TypeScript) and the reference provider's extractor (Python) read the synthetic
 * invoice format separately. They must report the same values, lines and anomalies on every fixture and on
 * generated invoices, including altered, mixed-currency, duplicate and illegible ones.
 */
const PY = path.join(import.meta.dirname, "../../../providers/reference-documents/extract.py");

function python(inputs: ExtractionInput[]): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const p = execFile("python3", ["-I", PY], { maxBuffer: 64 * 1024 * 1024 }, (err, out) =>
      err ? reject(err) : resolve(JSON.parse(out)),
    );
    p.stdin?.end(JSON.stringify(inputs));
  });
}

describe("document-grounding-v1: TypeScript and Python agree (cross-implementation)", () => {
  it("on every fixture and 400 generated invoices", async () => {
    const inputs = [
      ...Object.values(INVOICES).map((t) => extractionInput(t)),
      extractionInput(INVOICES.clean, { knownInvoiceNumbers: ["INV-2026-0042"] }),
      ...generatedInvoices(400),
    ];
    const py = await python(inputs);
    const mismatches = inputs.filter(
      (inp, i) => canonicalize(honestExtraction(inp) as never) !== canonicalize(py[i] as never),
    );
    expect(mismatches.length).toBe(0);
    // The generator covers every failure kind.
    const flags = new Set(py.flatMap((e) => (e as { anomalies: string[] }).anomalies));
    expect([...flags].sort()).toEqual([
      "ARITHMETIC_MISMATCH",
      "DUPLICATE_INVOICE",
      "ILLEGIBLE_TEXT",
      "MULTIPLE_CURRENCIES",
    ]);
  });
});
