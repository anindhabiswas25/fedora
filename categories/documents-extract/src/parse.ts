/**
 * The evaluator's own parser for synthetic-invoice-text v1, part of document-grounding-v1's codeHash. It is
 * written separately from the reference provider (providers/reference-documents, Python); the two must
 * agree on every fixture and generated invoice (test/cross-impl.test.ts).
 *
 * Format: pages separated by form feed (U+000C); lines numbered from 1 within a page. Header fields are
 * `Label: value` lines; line items are `description | qty | unit price | amount` rows; an amount may carry
 * a three-letter currency code after it. `[illegible]` marks text the document does not let anyone read.
 */
import { sha256Label } from "@fedora/domain";

export const EXTRACTION_FILE = "extraction.json";

export const FIELDS = [
  "invoiceNumber",
  "issueDate",
  "vendorName",
  "currency",
  "subtotal",
  "tax",
  "total",
] as const;
export type FieldName = (typeof FIELDS)[number];

export const ANOMALIES = [
  "ARITHMETIC_MISMATCH",
  "MULTIPLE_CURRENCIES",
  "DUPLICATE_INVOICE",
  "ILLEGIBLE_TEXT",
] as const;
export type Anomaly = (typeof ANOMALIES)[number];

const LABELS: [RegExp, FieldName][] = [
  [/^Invoice No$/, "invoiceNumber"],
  [/^Issue Date$/, "issueDate"],
  [/^Vendor$/, "vendorName"],
  [/^Currency$/, "currency"],
  [/^Subtotal$/, "subtotal"],
  [/^Tax( \([^)]{1,20}\))?$/, "tax"],
  [/^Total$/, "total"],
];
const MONEY = new Set<FieldName>(["subtotal", "tax", "total"]);
const AMOUNT = /^(\d{1,12}\.\d{2})(?: ([A-Z]{3}))?$/;
const ILLEGIBLE = "[illegible]";

export interface Located<T> {
  value: T;
  page: number;
  line: number;
}
export interface ParsedItem {
  description: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  page: number;
  line: number;
}
export interface ParsedInvoice {
  /** null: the field's line exists but cannot be read with certainty; absent: no such line. */
  fields: Partial<Record<FieldName, Located<string | null>>>;
  items: ParsedItem[];
  /** True when an item row could not be read (the item list is then uncertain). */
  itemsUncertain: boolean;
  currencies: Set<string>;
  illegible: boolean;
}

export const documentHashOf = (text: string) => sha256Label(new TextEncoder().encode(text));

/** pages[p][l] is the text of page p+1, line l+1. */
export const pagesOf = (text: string) => text.split("\f").map((p) => p.split(/\r?\n/));

/** Cents as a bigint; null when not a two-decimal amount. */
export function cents(s: string): bigint | null {
  return /^\d{1,12}\.\d{2}$/.test(s) ? BigInt(s.replace(".", "")) : null;
}

export function parseInvoice(text: string): ParsedInvoice {
  const out: ParsedInvoice = {
    fields: {},
    items: [],
    itemsUncertain: false,
    currencies: new Set(),
    illegible: text.includes(ILLEGIBLE),
  };
  pagesOf(text).forEach((lines, pi) => {
    lines.forEach((raw, li) => {
      const line = raw.trim();
      const at = { page: pi + 1, line: li + 1 };
      const cells = line.split(" | ");
      if (cells.length === 4) {
        if (cells[0] === "Description") return;
        const [description, quantity, unitPrice, amount] = cells.map((c) => c.trim()) as [
          string,
          string,
          string,
          string,
        ];
        const a = AMOUNT.exec(amount);
        const u = AMOUNT.exec(unitPrice);
        if (!a || !u || !/^\d{1,6}$/.test(quantity) || description.length === 0) {
          out.itemsUncertain = true;
          return;
        }
        if (a[2]) out.currencies.add(a[2]);
        if (u[2]) out.currencies.add(u[2]);
        out.items.push({
          description,
          quantity,
          unitPrice: u[1] as string,
          amount: a[1] as string,
          ...at,
        });
        return;
      }
      const colon = line.indexOf(":");
      if (colon <= 0) return;
      const label = line.slice(0, colon).trim();
      const value = line.slice(colon + 1).trim();
      const field = LABELS.find(([re]) => re.test(label))?.[1];
      if (!field || field in out.fields) return;
      let v: string | null = value.length > 0 && !value.includes(ILLEGIBLE) ? value : null;
      if (v !== null && MONEY.has(field)) {
        const m = AMOUNT.exec(v);
        if (m?.[2]) out.currencies.add(m[2]);
        v = m ? (m[1] as string) : null;
      }
      if (v !== null && field === "currency" && !/^[A-Z]{3}$/.test(v)) v = null;
      if (v !== null && field === "issueDate" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) v = null;
      out.fields[field] = { value: v, ...at };
    });
  });
  return out;
}

/** The anomalies a correct extraction must flag. */
export function anomaliesOf(p: ParsedInvoice, knownInvoiceNumbers: readonly string[]): Anomaly[] {
  const found = new Set<Anomaly>();
  const f = (k: FieldName) => p.fields[k]?.value ?? null;
  const sub = cents(f("subtotal") ?? "");
  const tax = cents(f("tax") ?? "");
  const total = cents(f("total") ?? "");
  const lineSum = p.items.reduce((s, i) => s + (cents(i.amount) ?? 0n), 0n);
  const badLine = p.items.some(
    (i) => (cents(i.unitPrice) ?? 0n) * BigInt(i.quantity) !== cents(i.amount),
  );
  if (
    badLine ||
    (!p.itemsUncertain && p.items.length > 0 && sub !== null && lineSum !== sub) ||
    (sub !== null && tax !== null && total !== null && sub + tax !== total)
  )
    found.add("ARITHMETIC_MISMATCH");
  const currency = f("currency");
  if ([...p.currencies].some((c) => c !== currency)) found.add("MULTIPLE_CURRENCIES");
  const number = f("invoiceNumber");
  if (number !== null && knownInvoiceNumbers.includes(number)) found.add("DUPLICATE_INVOICE");
  if (p.illegible) found.add("ILLEGIBLE_TEXT");
  return ANOMALIES.filter((a) => found.has(a));
}
