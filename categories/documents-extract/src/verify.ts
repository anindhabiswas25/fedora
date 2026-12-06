/**
 * document-grounding-v1 verification, after the generic core (integrity, scope, required artifacts). The
 * evaluator parses the document itself (src/parse.ts) and compares, offline:
 *
 *   de.extraction  extraction.json well formed                                 → REJECT MALFORMED_OUTPUT
 *   de.document    it is for the agreed document (sha256)                      → REJECT DOCUMENT_MISMATCH
 *   de.required    every requested field is reported (a value or null)        → REJECT MISSING_FIELD
 *   de.amounts     subtotal, tax and total equal the document's (DOC-01)       → REJECT WRONG_TOTAL
 *   de.currency    the currency equals the document's (DOC-01)                 → REJECT WRONG_CURRENCY
 *   de.values      other fields and line items equal the document's            → REJECT WRONG_VALUE
 *   de.grounding   each value appears on the page and line it cites             → REJECT UNGROUNDED_VALUE
 *   de.anomalies   exactly the document's anomalies are flagged (altered totals, → REJECT ANOMALY_MISMATCH
 *                  mixed currencies, a duplicate invoice number, illegible text)
 *   de.summary     the manifest summary and outputHash match                   → REJECT SUMMARY_MISMATCH
 *   de.review      anything uncertain or anomalous goes to the agreed reviewer  → INCONCLUSIVE NEEDS_HUMAN_REVIEW
 *                  (without review terms the job abstains and the vault is refunded at expiry)
 *
 * Nothing here pays an invoice or decides whether to: the outcome says so (`paymentInitiated: false`).
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import {
  ANOMALIES,
  type Anomaly,
  anomaliesOf,
  documentHashOf,
  EXTRACTION_FILE,
  type FieldName,
  pagesOf,
  parseInvoice,
} from "./parse.ts";
import { EXTRACTION_SCHEMAS } from "./schemas.ts";

/** No host resources: the document is in the agreement. */
export type ExtractionEnvironment = Record<string, never>;

export interface ExtractionInput {
  document: { name: string; format: "synthetic-invoice-text-v1"; text: string };
  fields: FieldName[];
  lineItems: boolean;
  knownInvoiceNumbers: string[];
  confidenceThreshold: number;
}

export interface ExtractedField {
  value: string | null;
  page: number | null;
  line: number | null;
  confidence: number;
}

export interface Extraction {
  type: "fedora.document-extraction";
  schemaVersion: "1.0";
  documentSha256: string;
  fields: Partial<Record<FieldName, ExtractedField>>;
  lineItems: {
    description: string;
    quantity: string;
    unitPrice: string;
    amount: string;
    page: number;
    line: number;
  }[];
  anomalies: Anomaly[];
}

const REJECTS = [
  "MALFORMED_OUTPUT",
  "DOCUMENT_MISMATCH",
  "MISSING_FIELD",
  "WRONG_TOTAL",
  "WRONG_CURRENCY",
  "WRONG_VALUE",
  "UNGROUNDED_VALUE",
  "ANOMALY_MISMATCH",
  "SUMMARY_MISMATCH",
] as const;
const MONEY: FieldName[] = ["subtotal", "tax", "total"];

export const extractionSummaryOf = (e: Extraction) => ({
  fields: Object.keys(e.fields).length,
  lineItems: e.lineItems.length,
  anomalies: e.anomalies.length,
});

export async function verifyExtraction(
  ctx: VerifyContext<ExtractionEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as ExtractionInput;
  const checks: CheckResult[] = [];
  const add = (id: string, ok: boolean, reasonCode: string, detail: string) =>
    checks.push({
      id,
      result: ok ? "PASS" : "FAIL",
      reasonCode: ok ? "OK" : reasonCode,
      evidenceRefs: [EXTRACTION_FILE],
      ...(ok ? {} : { detail: detail.slice(0, 1900) }),
    });

  const bytes = ctx.files.get(EXTRACTION_FILE) as Uint8Array;
  let doc: Extraction | null = null;
  if (bytes.length <= 1_048_576) {
    try {
      doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      doc = null;
    }
  }
  const issues =
    doc === null ? ["not JSON or too large"] : payloadIssues(EXTRACTION_SCHEMAS.output, doc);
  add("de.extraction", issues.length === 0, "MALFORMED_OUTPUT", issues.join("; "));
  if (issues.length > 0 || doc === null)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };
  const e = doc;

  const text = input.document.text;
  const sha = documentHashOf(text);
  add(
    "de.document",
    e.documentSha256 === sha,
    "DOCUMENT_MISMATCH",
    "the extraction is for another document",
  );

  const missing = input.fields.filter((f) => !e.fields[f]);
  add("de.required", missing.length === 0, "MISSING_FIELD", `not reported: ${missing.join(", ")}`);

  // Compare with the evaluator's own parse, field by field, where the document can be read.
  const parsed = parseInvoice(text);
  const wrong = { money: [] as string[], currency: [] as string[], other: [] as string[] };
  for (const f of input.fields) {
    const v = e.fields[f]?.value ?? null;
    if (v === null) continue;
    const p = parsed.fields[f];
    if (p && p.value === null) continue; // unreadable in the document: grounding decides
    if (v === (p?.value ?? null)) continue;
    const msg = `${f}: reported ${v}, document says ${p?.value ?? "nothing"}`;
    if (MONEY.includes(f)) wrong.money.push(msg);
    else if (f === "currency") wrong.currency.push(msg);
    else wrong.other.push(msg);
  }
  if (input.lineItems && !parsed.itemsUncertain) {
    const strip = (i: {
      description: string;
      quantity: string;
      unitPrice: string;
      amount: string;
    }) =>
      canonicalize({
        description: i.description,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        amount: i.amount,
      });
    if (canonicalize(e.lineItems.map(strip)) !== canonicalize(parsed.items.map(strip)))
      wrong.other.push(
        `line items differ from the document (${e.lineItems.length} reported, ${parsed.items.length} in the document)`,
      );
  }
  add("de.amounts", wrong.money.length === 0, "WRONG_TOTAL", wrong.money.join("; "));
  add("de.currency", wrong.currency.length === 0, "WRONG_CURRENCY", wrong.currency.join("; "));
  add("de.values", wrong.other.length === 0, "WRONG_VALUE", wrong.other.join("; "));

  // Grounding: every reported value is on the page and line it cites.
  const pages = pagesOf(text);
  const lineAt = (page: number | null, line: number | null) =>
    page && line ? (pages[page - 1]?.[line - 1] ?? null) : null;
  const ungrounded: string[] = [];
  for (const f of input.fields) {
    const x = e.fields[f];
    if (!x || x.value === null) continue;
    if (!lineAt(x.page, x.line)?.includes(x.value)) ungrounded.push(f);
  }
  if (input.lineItems)
    e.lineItems.forEach((i, n) => {
      const l = lineAt(i.page, i.line);
      if (!l?.includes(i.description) || !l.includes(i.amount)) ungrounded.push(`lineItems[${n}]`);
    });
  add(
    "de.grounding",
    ungrounded.length === 0,
    "UNGROUNDED_VALUE",
    `not on the cited line: ${ungrounded.join(", ")}`,
  );

  const expected = anomaliesOf(parsed, input.knownInvoiceNumbers);
  const reported = ANOMALIES.filter((a) => e.anomalies.includes(a));
  add(
    "de.anomalies",
    canonicalize(reported) === canonicalize(expected),
    "ANOMALY_MISMATCH",
    `flagged [${reported.join(", ")}], the document has [${expected.join(", ")}]`,
  );

  add(
    "de.summary",
    canonicalize(ctx.evidence.summary) === canonicalize(extractionSummaryOf(e)) &&
      ctx.evidence.outputHash === sha256Label(bytes),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );

  const failed = REJECTS.find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };

  // Uncertain fields and every anomaly go to a human; never to an automatic acceptance.
  const needsReview = [
    ...input.fields.filter((f) => {
      const x = e.fields[f];
      return (
        !x ||
        x.value === null ||
        x.confidence < input.confidenceThreshold ||
        (parsed.fields[f]?.value ?? null) === null
      );
    }),
    ...(input.lineItems && parsed.itemsUncertain ? ["lineItems"] : []),
    ...expected,
  ];
  const reviewed = ctx.agreement.review !== undefined;
  checks.push({
    id: "de.review",
    result: needsReview.length === 0 || reviewed ? "PASS" : "UNKNOWN",
    reasonCode: needsReview.length === 0 || reviewed ? "OK" : "NEEDS_HUMAN_REVIEW",
    evidenceRefs: [EXTRACTION_FILE],
    ...(needsReview.length === 0
      ? {}
      : { detail: `for the reviewer: ${needsReview.join(", ")}`.slice(0, 1900) }),
  });
  if (needsReview.length > 0 && !reviewed)
    return { decision: "INCONCLUSIVE", reasonCode: "NEEDS_HUMAN_REVIEW", checks };

  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      documentSha256: sha,
      values: Object.fromEntries(input.fields.map((f) => [f, e.fields[f]?.value ?? null])),
      lineItems: e.lineItems.length,
      anomalies: expected,
      needsReview,
      established: [
        "values-match-independent-parse",
        "values-grounded-in-document",
        "anomalies-flagged",
      ],
      notAssessed: ["authenticity-of-document", "whether-to-pay"],
      paymentInitiated: false,
    },
  };
}
