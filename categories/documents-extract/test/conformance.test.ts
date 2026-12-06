import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import {
  documentGroundingPlugin,
  extractionInput,
  honestExtraction,
  IMPLEMENTATION_FILES,
  INVOICES,
  parseInvoice,
} from "../src/index.ts";

describe("document-grounding-v1 plugin conformance (TR-01, DOC-01)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(documentGroundingPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(21);
  });

  it("reads the known answers of the clean invoice", () => {
    const p = parseInvoice(INVOICES.clean);
    expect(Object.fromEntries(Object.entries(p.fields).map(([k, v]) => [k, v?.value]))).toEqual({
      invoiceNumber: "INV-2026-0042",
      issueDate: "2026-11-30",
      vendorName: "Northwind Synthetic Supplies Ltd",
      currency: "EUR",
      subtotal: "149.99",
      tax: "28.50",
      total: "178.49",
    });
    expect(p.items.map((i) => i.amount)).toEqual(["50.00", "99.99"]);
  });

  it("flags each failure fixture", () => {
    const flags = (text: string, known: string[] = []) =>
      honestExtraction(extractionInput(text, { knownInvoiceNumbers: known })).anomalies;
    expect(flags(INVOICES.clean)).toEqual([]);
    expect(flags(INVOICES.altered)).toEqual(["ARITHMETIC_MISMATCH"]);
    expect(flags(INVOICES.multicurrency)).toEqual(["MULTIPLE_CURRENCIES"]);
    expect(flags(INVOICES.illegible)).toEqual(["ILLEGIBLE_TEXT"]);
    expect(flags(INVOICES.clean, ["INV-2026-0042"])).toEqual(["DUPLICATE_INVOICE"]);
  });
});
