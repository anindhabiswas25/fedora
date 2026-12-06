# data.retrieve: profile `data-provenance-v1` 1.0.0

A provider retrieves records from sources the agreement names and licenses. The evaluator checks license,
freshness, query scope and record hashes, then refetches a deterministic sample from the sources.

Assurance modes: `a0-integrity` and `a2-source-grounded`.

**What it establishes:** license, freshness and the provenance of the sample.
**What it does not assess:** completeness, and the accuracy of the source data. Every accepted outcome
says so.

Sources are owned or synthetic data, or openly licensed data. There is no scraping.

## Input (agreement `input`)

```json
{ "sources": [ { "sourceId", "baseUrl", "license": "owned" | "synthetic" | "cc0-1.0" | "cc-by-4.0", "attribution"? } ],
  "query": { "recordType", "filter"?: { "<field>": "<value>" }, "fields": [ … ], "maxAgeSeconds", "limit" },
  "sampleSize": 1-20 }
```

**D-03, eligibility:** a source with any other license fails the input schema. The request is refused
before a quote exists.

## Source protocol v1

- `GET {baseUrl}/records/{recordType}` returns `{ records: [ {id, updatedAt, fields} ] }`, sorted by `id`.
- `GET {baseUrl}/records/{recordType}/{id}` returns the record, or 404.

On a public chain the evaluator reaches sources only through `netguard`: public HTTPS addresses only, the
connection pinned to the checked IP, no redirects, a capped body and a timeout.

## Retrieval rules (provider)

For each source, in agreement order, take from its listing the records that:

- are fresh: `updatedAt ≥ deliveryDeadline − maxAgeSeconds`, a fixed point both sides compute from the
  agreement
- match the `filter` exactly, comparing as strings
- carry every required field

Take at most `limit` in total, and deliver each record exactly as served:

```json
{ "sourceId", "recordId", "updatedAt", "fields", "recordHash" }
```

Here `recordHash = sha256(JCS({sourceId, id, updatedAt, fields}))`. The output is `dataset.json`:

```json
{ "type": "fedora.retrieved-dataset", "schemaVersion": "1.0", "records": [ … ] }
```

The evidence `summary` is `{records, sources}`. `outputHash` is the sha256 of `dataset.json`.

## Verification

| Check | Fails when | Verdict |
| --- | --- | --- |
| `dr.dataset` | not JSON, too large, or off-schema | REJECT `MALFORMED_OUTPUT` |
| `dr.license` | a record comes from a source the agreement does not license (D-03) | REJECT `UNLICENSED_SOURCE` |
| `dr.freshness` | a record is older than the freshness bound (D-03) | REJECT `STALE_DATA` |
| `dr.query` | a duplicate, a missing required field, a record outside the filter, or over the limit | REJECT `QUERY_MISMATCH` |
| `dr.hashes` | a `recordHash` does not match its record | REJECT `PROVENANCE_MISMATCH` |
| `dr.sample` | a sampled record is absent or different at its source | REJECT `PROVENANCE_MISMATCH` |
| `dr.sample` | the source is unreachable | INCONCLUSIVE `SOURCE_UNAVAILABLE` |
| `dr.sample` | the source updated the record after delivery | INCONCLUSIVE `SOURCE_CHANGED` |
| `dr.summary` | the summary or `outputHash` is wrong | REJECT `SUMMARY_MISMATCH` |

The sample is the first `sampleSize` records ordered by `sha256(jobId | recordHash)`. Neither party
chooses it. It is refetched only after every other check has passed, so a rejection never depends on the
network.

## Limits

- **Completeness is not assessed.** A provider could leave matching records out. A completeness check
  would need a consistent snapshot of the source listing.
- **Sampling catches a fabricated record only if that record is sampled.** Set `sampleSize` to the limit
  to check every record.
- **The source itself is trusted for its own records.** Provenance shows that a record came from the
  source, not that the source is right.
- **The reference sources and provider are first-party and synthetic** (disclosed).
