# data.transform: profile `data-transform-v1` 1.0.0

This is Fedora's first category outside software QA. A provider transforms a structured dataset with an
agreed recipe. The evaluator recomputes the recipe from the agreement's own committed input and compares
the result. The recipe is data, not code: it has no formulas, no expressions and no user code.

Assurance modes: `a0-integrity` and `a1-deterministic`.

The evaluator's implementation is `src/recipe.ts` (TypeScript). The reference provider's implementation is
`providers/reference-data-transform/transform.py` (Python). They were written separately from this
specification. `test/cross-impl.test.ts` checks that they agree byte for byte on 3 reference datasets, on
400 generated messy datasets and on unprocessable inputs.

## Input (agreement `input`)

```json
{ "dataset": { "format": "csv", "content": "<UTF-8 CSV, at most 65 536 characters>" },
  "recipe":  { "id": "normalize-dedupe-v1",
               "columns": [{ "name": "customer_id", "source": "Customer ID", "type": "integer", "required": true }, …],
               "keyColumns": ["customer_id"], "dedupe": "keep-first", "totals": ["balance"] } }
```

The dataset is inline and committed by the agreement's `termsHash`. Only public, synthetic data is
allowed in this version.

## Recipe `normalize-dedupe-v1`

### 1. CSV parsing

- A leading BOM is removed. CRLF and lone CR become LF.
- Records follow RFC 4180:
  - A field is quoted with `"`, and `""` inside quotes is a literal quote.
  - Quoted fields may contain `,` and line breaks.
  - These are malformed:
    - text after a closing quote, other than `,` or a line break
    - a `"` inside an unquoted field
    - an unterminated quote
- A blank line is not a record.

### 2. Header

- The first record is the header. Its names are trimmed of spaces and tabs.
- These make the input unprocessable:
  - duplicate header names
  - a recipe `source` missing from the header

### 3. Recipe checks

These make the input unprocessable:

- column names are not unique
- `decimals` is missing on a decimal column, or present on a non-decimal column
- `case` is not `none` on a non-string column
- a key column is undefined or not required
- a total column is undefined or not integer or decimal

### 4. Data rows

Data rows are numbered from 1 in input order.

- A row with a field count different from the header is invalid (`field_count`).
- Otherwise each recipe column is taken in recipe order, from its `source` field. The value is trimmed of
  spaces and tabs.
  - **Empty:** if the column is required, the row is invalid (`missing`, the first such column).
    Otherwise the value is empty.
  - **string:** runs of spaces and tabs become one space. `case` maps ASCII letters only. A value starting
    with `=`, `+`, `-` or `@` gets a leading `'`, which guards against spreadsheet formula injection.
  - **integer:** must match `[+-]?[0-9]+`. Output is canonical: no `+`, no leading zeros, `-0` becomes `0`.
    Otherwise the row is invalid (`format`).
  - **decimal:** must match `[+-]?[0-9]+(\.[0-9]+)?`. It is rounded to `decimals` places, half away from
    zero, and written with exactly that many places. A zero result is unsigned.
  - **date:** accepts `YYYY-MM-DD`, `YYYY/MM/DD` and `DD.MM.YYYY`, and must be a real Gregorian date. It
    is written as `YYYY-MM-DD`.
- A row is invalid at its first failing column.

### 5. Deduplication

Among valid rows, the key is the tuple of normalized key-column values. The first row with a key is kept.
A later row with the same key is a `duplicate` of the first.

### 6. Outputs

**`output.csv`** (`text/plain`)

- The header is the recipe column names. Kept rows follow in input order.
- A field is quoted only if it contains `"`, `,` or LF.
- Every record ends with LF.

**`mapping.json`** (RFC 8785)

- Shape: `{type: "fedora.data-transform-mapping", schemaVersion: "1.0", rows}`.
- There is one entry per data row, in order:
  - `{input, output, status: "kept"}`
  - `{input, output: null, status: "duplicate", duplicateOf}`
  - `{input, output: null, status: "invalid", column, problem}`

**`report.json`** (RFC 8785)

- Shape: `{type: "fedora.data-transform-report", schemaVersion: "1.0", recipe, inputRows, outputRows,
  duplicates, invalid, totals}`.
- Totals are summed over kept rows, skipping empty values. An integer column totals as an integer; a
  decimal column totals at its places.

The evidence manifest's `summary` is `{inputRows, outputRows, duplicates, invalid}`. Its `outputHash` is
the sha256 of `report.json`.

## Verification

The checks run in this order. The first failing reason is the verdict reason.

| Check | Fails when | Verdict |
| --- | --- | --- |
| `dt.report` | a file is not UTF-8 or JSON, or `report.json` does not match its schema | REJECT `MALFORMED_OUTPUT` |
| `dt.rows` | the output's records by key are not exactly the expected ones: a missing, duplicated or extra row (D-02) | REJECT `ROW_CONSERVATION` |
| `dt.totals` | the totals over the delivered rows, or as reported, differ (D-02) | REJECT `TOTALS_MISMATCH` |
| `dt.injection` | a text cell starts with `=`, `+`, `-` or `@` | REJECT `FORMULA_INJECTION` |
| `dt.output` | `output.csv` is not byte-identical to the recomputation | REJECT `OUTPUT_MISMATCH` |
| `dt.mapping` | the row mapping differs | REJECT `MAPPING_MISMATCH` |
| `dt.accounting` | the report differs | REJECT `REPORT_MISMATCH` |
| `dt.summary` | the manifest summary or `outputHash` is wrong | REJECT `SUMMARY_MISMATCH` |
| `dt.input` | the input is outside this specification | INCONCLUSIVE `INPUT_UNPROCESSABLE` |

An ACCEPT carries the subject outcome `{inputRows, outputRows, duplicates, invalid, totals}`: what the data
showed, separate from whether the delivery was correct.

The gold set (`src/gold.ts`, 15 cases) covers:

- 3 honest deliveries
- a dropped row and a duplicated row (D-02)
- a wrong total and an altered amount
- formula injection
- a wrong date format and reordered rows
- a wrong mapping, a report count lie and a summary lie
- a malformed report
- an unprocessable input

## Limits

- **Recomputation is exact.** There is no tolerance band, and no aggregation beyond column totals.
- **The data must be inline, public and synthetic,** at most 65 536 characters. Larger or private datasets
  need artifact inputs and a managed runtime.
- **The CSV dialect is fixed:** comma separator, double-quote quoting, ASCII-only case mapping. Dates come
  in three accepted formats.
- **The reference provider is first-party.** The verification does not depend on trusting it.
