# documents.extract: profile `document-grounding-v1` 1.0.0

A provider extracts agreed fields and line items from an authorized document.

Assurance modes: `a0-integrity`, `a1-deterministic`, `a2-source-grounded` and `a4-human-review`. **Human
review is optional** (ADR-012).

Documents are synthetic only, in the `synthetic-invoice-text-v1` format:

- pages are separated by form feeds
- header fields are `Label: value` lines
- line items are `description | qty | unit price | amount` rows
- `[illegible]` marks text nobody can read

The document travels in the agreement, so the data class rules decide who may receive it. Real personal
data is out of scope.

## What the evaluator checks

The evaluator parses the document itself (`src/parse.ts`) and compares:

| Check | Result if it fails |
| --- | --- |
| Subtotal, tax and total equal the document's (DOC-01) | REJECT `WRONG_TOTAL` |
| The currency equals the document's (DOC-01) | REJECT `WRONG_CURRENCY` |
| Other fields and line items equal the document's | REJECT `WRONG_VALUE` |
| Each value appears on the page and line it cites | REJECT `UNGROUNDED_VALUE` |
| Exactly the document's anomalies are flagged | REJECT `ANOMALY_MISMATCH` |
| The extraction covers the agreed document | REJECT `DOCUMENT_MISMATCH` |
| Every requested field is reported | REJECT `MISSING_FIELD` |

The anomalies are:

- `ARITHMETIC_MISMATCH`: an altered total
- `MULTIPLE_CURRENCIES`
- `DUPLICATE_INVOICE`: an invoice number the buyer already holds
- `ILLEGIBLE_TEXT`: a corrupted page

**Uncertain fields and anomalies** are listed in `needsReview`. These are fields reported as unknown,
fields below the agreed confidence, or fields the document does not let anyone read.

- With review terms, they go to the agreed reviewer, who signs the verdict.
- Without review terms, the job abstains (INCONCLUSIVE `NEEDS_HUMAN_REVIEW`) and expires to a refund.

**Nothing pays an invoice.** Every outcome says `paymentInitiated: false`, and lists the authenticity of the
document and whether to pay as not assessed.

## Implementations

- **Evaluator parser:** TypeScript.
- **Reference provider:** a separately written Python extractor (`providers/reference-documents`).
- **Cross-check:** `test/cross-impl.test.ts` requires the two to agree on every fixture and on 400
  generated invoices, including altered, mixed-currency, duplicate and illegible ones.

## Gold set

21 cases: 5 ACCEPT, 13 REJECT and 3 INCONCLUSIVE.
