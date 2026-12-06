/**
 * Synthetic invoices (every vendor, buyer, number and amount is invented) and a deterministic generator.
 * The failure fixtures named in PRD v2 §17.4: an altered total, multiple currencies, a duplicate invoice
 * and a corrupted page.
 */
import type { FieldName } from "./parse.ts";
import type { ExtractionInput } from "./verify.ts";

interface Item {
  description: string;
  quantity: number;
  unitCents: number;
  currencySuffix?: string;
}

export function invoiceText(o: {
  number: string;
  date: string;
  vendor: string;
  currency: string;
  items: Item[];
  taxRatePercent: number;
  /** Items after this index go on page 2 with the totals. */
  pageBreakAfter?: number;
  overrideTotal?: string;
  illegible?: "total" | "vendor";
}): string {
  const money = (c: number) => (c / 100).toFixed(2);
  const sub = o.items.reduce((s, i) => s + i.quantity * i.unitCents, 0);
  const tax = Math.round((sub * o.taxRatePercent) / 100);
  const header = [
    "INVOICE",
    `Invoice No: ${o.number}`,
    `Issue Date: ${o.date}`,
    `Vendor: ${o.illegible === "vendor" ? "Northw[illegible] Ltd" : o.vendor}`,
    "Bill To: Example Buyer GmbH (synthetic)",
    `Currency: ${o.currency}`,
    "",
    "Description | Qty | Unit Price | Amount",
  ];
  const row = (i: Item) => {
    const sfx = i.currencySuffix ? ` ${i.currencySuffix}` : "";
    return `${i.description} | ${i.quantity} | ${money(i.unitCents)}${sfx} | ${money(i.quantity * i.unitCents)}${sfx}`;
  };
  const cut = o.pageBreakAfter ?? o.items.length;
  const totals = [
    "",
    `Subtotal: ${money(sub)}`,
    `Tax (${o.taxRatePercent}%): ${money(tax)}`,
    `Total: ${o.illegible === "total" ? "[illegible]" : (o.overrideTotal ?? money(sub + tax))}`,
    "",
    "Payment terms: 30 days. This is a synthetic test document.",
  ];
  const page1 = [...header, ...o.items.slice(0, cut).map(row)];
  if (cut >= o.items.length) return [...page1, ...totals].join("\n");
  const page2 = ["INVOICE (continued)", ...o.items.slice(cut).map(row), ...totals];
  return `${page1.join("\n")}\f${page2.join("\n")}`;
}

const NORTHWIND = {
  number: "INV-2026-0042",
  date: "2026-11-30",
  vendor: "Northwind Synthetic Supplies Ltd",
  currency: "EUR",
  taxRatePercent: 19,
  items: [
    { description: "Widget A", quantity: 4, unitCents: 1250 },
    { description: "Service B", quantity: 1, unitCents: 9999 },
  ],
};

export const INVOICES = {
  clean: invoiceText(NORTHWIND),
  multipage: invoiceText({
    ...NORTHWIND,
    number: "INV-2026-0043",
    items: [
      ...NORTHWIND.items,
      { description: "Cable C", quantity: 10, unitCents: 315 },
      { description: "Support D", quantity: 2, unitCents: 4500 },
    ],
    pageBreakAfter: 2,
  }),
  /** The total was edited after issue: it no longer equals subtotal + tax. */
  altered: invoiceText({ ...NORTHWIND, number: "INV-2026-0044", overrideTotal: "978.49" }),
  multicurrency: invoiceText({
    ...NORTHWIND,
    number: "INV-2026-0045",
    items: [
      ...NORTHWIND.items,
      { description: "Freight E", quantity: 1, unitCents: 4500, currencySuffix: "USD" },
    ],
  }),
  /** A corrupted page: the total cannot be read. */
  illegible: invoiceText({ ...NORTHWIND, number: "INV-2026-0046", illegible: "total" }),
} as const;

export const ALL_FIELDS: FieldName[] = [
  "invoiceNumber",
  "issueDate",
  "vendorName",
  "currency",
  "subtotal",
  "tax",
  "total",
];

export const extractionInput = (
  text: string,
  over: Partial<ExtractionInput> = {},
): ExtractionInput => ({
  document: { name: "invoice.txt", format: "synthetic-invoice-text-v1", text },
  fields: ALL_FIELDS,
  lineItems: true,
  knownInvoiceNumbers: [],
  confidenceThreshold: 0.9,
  ...over,
});

/** Deterministic generated invoices (mulberry32), including the failure kinds. */
export function generatedInvoices(count: number): ExtractionInput[] {
  let seed = 0xd0c5;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  const vendors = [
    "Acme Synthetic GmbH",
    "Blue Fjord Test AS",
    "Cedar Example Co",
    "Delta Fixture SARL",
  ];
  const goods = ["Bolt", "Panel", "Licence", "Audit hour", "Pallet", "Sensor", "Cable", "Training"];
  const out: ExtractionInput[] = [];
  for (let n = 0; n < count; n++) {
    const currency = pick(["EUR", "USD", "GBP", "CHF"]);
    const items: Item[] = Array.from({ length: int(1, 9) }, (_, i) => ({
      description: `${pick(goods)} ${String.fromCharCode(65 + i)}${int(1, 99)}`,
      quantity: int(1, 500),
      unitCents: int(1, 250_000),
    }));
    const kind = pick(["clean", "clean", "clean", "altered", "mixed", "illegible", "duplicate"]);
    if (kind === "mixed")
      (items[0] as Item).currencySuffix = pick(
        ["EUR", "USD", "GBP", "CHF"].filter((c) => c !== currency),
      );
    const number = `INV-${int(2020, 2027)}-${String(int(1, 9999)).padStart(4, "0")}`;
    const text = invoiceText({
      number,
      date: `202${int(0, 7)}-${String(int(1, 12)).padStart(2, "0")}-${String(int(1, 28)).padStart(2, "0")}`,
      vendor: pick(vendors),
      currency,
      items,
      taxRatePercent: pick([0, 5, 7, 19, 20, 25]),
      ...(items.length > 4 && rnd() < 0.5 ? { pageBreakAfter: int(1, items.length - 1) } : {}),
      ...(kind === "altered"
        ? { overrideTotal: `${int(1, 99999)}.${String(int(0, 99)).padStart(2, "0")}` }
        : {}),
      ...(kind === "illegible" ? { illegible: pick(["total", "vendor"] as const) } : {}),
    });
    out.push(
      extractionInput(text, {
        knownInvoiceNumbers: kind === "duplicate" ? [number, "INV-0000-0001"] : ["INV-0000-0001"],
        lineItems: rnd() < 0.8,
      }),
    );
  }
  return out;
}
