/**
 * The honest extraction for a document, built from the evaluator's parse. Used for the gold set and
 * TypeScript test workers only; the reference provider is a separate Python implementation
 * (providers/reference-documents), compared with this one in test/cross-impl.test.ts.
 */
import { anomaliesOf, documentHashOf, parseInvoice } from "./parse.ts";
import type { Extraction, ExtractionInput } from "./verify.ts";

export function honestExtraction(input: ExtractionInput): Extraction {
  const p = parseInvoice(input.document.text);
  return {
    type: "fedora.document-extraction",
    schemaVersion: "1.0",
    documentSha256: documentHashOf(input.document.text),
    fields: Object.fromEntries(
      input.fields.map((f) => {
        const x = p.fields[f];
        return [
          f,
          x
            ? {
                value: x.value,
                page: x.page,
                line: x.line,
                confidence: x.value === null ? 0 : 0.99,
              }
            : { value: null, page: null, line: null, confidence: 0 },
        ];
      }),
    ),
    lineItems: input.lineItems
      ? p.items.map((i) => ({
          description: i.description,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          amount: i.amount,
          page: i.page,
          line: i.line,
        }))
      : [],
    anomalies: anomaliesOf(p, input.knownInvoiceNumbers),
  };
}
