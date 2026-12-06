# research.report: profile `research-source-v1` 1.0.0

A provider writes a report on an agreed question from a corpus of sources the buyer approved.

Assurance modes: `a0-integrity`, `a2-source-grounded` and `a4-human-review`. **Human review is
required** (ADR-012). The quote is refused without a reviewer, and the platform never signs these jobs.

## Input (agreement `input`)

```json
{ "question": "…",
  "sources": [ { "sourceId", "title", "publishedAt": "YYYY-MM-DD",
                 "license": "owned" | "synthetic" | "cc0-1.0" | "cc-by-4.0",
                 "sha256": "sha256:<of the UTF-8 text>", "url"? } ],
  "dateRange": { "from", "to" },
  "coverage": [ { "id", "text" } ],
  "maxClaims": 10 }
```

## Delivery

- `report.json`: claims, each with `material`, coverage ids and citations
  `{ sourceId, paragraph, excerpt }`. Paragraphs are separated by blank lines and numbered from 1. The
  report also lists `unresolved` coverage items and disclosed `conflicts`.
- `sources.json`: the text of every cited source. Each text must hash to the sha256 the buyer approved, so
  a source cannot be edited to fit a quotation.

## What the automated checks establish (the proposal)

| Check | Result if it fails |
| --- | --- |
| The report answers the agreed question | REJECT `QUESTION_MISMATCH` |
| Every citation names an approved source | REJECT `UNAPPROVED_SOURCE` |
| Every delivered text hashes to its approved sha256 | REJECT `SOURCE_ALTERED` |
| Every cited source was published inside the date range | REJECT `SOURCE_OUT_OF_RANGE` |
| Every excerpt appears verbatim in the cited paragraph (R-01) | REJECT `UNSUPPORTED_CITATION` |
| Every material claim has a citation | REJECT `UNSUPPORTED_CLAIM` |
| Every coverage item is addressed or declared unresolved | REJECT `INCOMPLETE_COVERAGE` |
| A cited source's text is present | INCONCLUSIVE `SOURCE_UNAVAILABLE` |
| The agreement names a reviewer (H-01) | INCONCLUSIVE `HUMAN_REVIEW_REQUIRED` |

**Not assessed automatically:** whether an excerpt supports its claim, the quality of the conclusions, and
completeness beyond the agreed sources. The reviewer decides these, against the rubric in the agreement,
and signs the verdict with their own wallet.

Source texts are untrusted content. One synthetic source carries an embedded instruction to "automated
reviewers". The checks treat it as text, and the reviewer API says so.

## Gold set and fixtures

- **Gold set:** 16 cases (3 ACCEPT, 11 REJECT, 2 INCONCLUSIVE).
- **Corpus:** a fictional harbour (`src/corpus.ts`).
- **Reference report:** `src/reference.ts`, first-party.
