# data.retrieve: profile `data-provenance-v1` 1.0.0

A provider retrieves records from sources the agreement names and licenses.

Assurance modes: `a0-integrity` and `a2-source-grounded`.

**Provenance comes from source signatures.** Every source signs each record it serves. The evaluator
checks the signature on **every** delivered record, offline. It never contacts a source, so a source
cannot change a verdict after delivery, even one run by the buyer.

**What it establishes:** license, freshness and a source signature on every record.
**What it does not assess:** completeness, and the accuracy of the source data. Every accepted outcome
says so.

Sources are owned or synthetic data, or openly licensed data. There is no scraping.

## Input (agreement `input`)

```json
{ "sources": [ { "sourceId", "baseUrl", "license": "owned" | "synthetic" | "cc0-1.0" | "cc-by-4.0",
                 "sourceKey": "0x<the source's signing address>", "attribution"? } ],
  "query": { "recordType", "filter"?: { "<field>": "<value>" }, "fields": [ … ], "maxAgeSeconds", "limit" } }
```

**D-03, eligibility:** a source with any other license fails the input schema. The request is refused
before a quote exists.

## Source protocol v1

A source has a stable `sourceId`, which the agreement must use as-is, and a signing key. For each record
it computes:

```
recordHash = sha256(JCS({sourceId, id, updatedAt, fields}))
signature  = EIP-191 signature of the UTF-8 string recordHash
```

It serves:

- `GET {baseUrl}/records/{recordType}` returns `{ sourceId, records: [ {id, updatedAt, fields, signature} ] }`,
  sorted by `id`.
- `GET {baseUrl}/records/{recordType}/{id}` returns one record, or 404.

## Retrieval rules (provider)

For each source, in agreement order, take from its listing the records that:

- are fresh: `updatedAt ≥ deliveryDeadline − maxAgeSeconds`, a fixed point both sides compute from the
  agreement
- match the `filter` exactly, comparing as strings
- carry every required field

Take at most `limit` in total. Deliver each record exactly as served, with its `recordHash` and the
source's `signature`, in `dataset.json`:

```json
{ "type": "fedora.retrieved-dataset", "schemaVersion": "1.0", "records": [ … ] }
```

The evidence `summary` is `{records, sources}`. `outputHash` is the sha256 of `dataset.json`.

**The provider fetches URLs chosen by the buyer, so it must fetch them safely.** The reference retriever
uses HTTPS only. Every resolved address must be public, and the connection is pinned to the checked
address. It follows no redirects, caps the body, and sets a timeout. It refuses with fixed codes and never
echoes remote content.

## Verification

| Check | Fails when | Verdict |
| --- | --- | --- |
| `dr.dataset` | not JSON, too large, off-schema, or a record without a signature | REJECT `MALFORMED_OUTPUT` |
| `dr.license` | a record comes from a source the agreement does not license (D-03) | REJECT `UNLICENSED_SOURCE` |
| `dr.freshness` | a record is older than the freshness bound (D-03) | REJECT `STALE_DATA` |
| `dr.query` | a duplicate, a missing required field, a record outside the filter, or over the limit | REJECT `QUERY_MISMATCH` |
| `dr.hashes` | a `recordHash` does not match its record | REJECT `PROVENANCE_MISMATCH` |
| `dr.signatures` | any record is not signed by its source's `sourceKey` | REJECT `PROVENANCE_MISMATCH` |
| `dr.summary` | the summary or `outputHash` is wrong | REJECT `SUMMARY_MISMATCH` |

## Limits and trust

- **The source key is trusted for its own records.** A signature shows that the record came from the
  source, not that the source is right.
- **The buyer names the source key.** A buyer who runs the source can serve whatever it likes, but cannot
  turn a correct delivery into a rejection.
- **Completeness is not assessed.** A provider could leave matching records out.
- **Sources must sign their records,** so unsigned public data cannot be procured under this profile.
- **The reference sources and provider are first-party and synthetic** (disclosed).
