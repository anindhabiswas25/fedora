# compute.batch: profile `compute-replay-v1` 1.0.0

A provider runs a reviewed, deterministic computation on a typed dataset. The evaluator recomputes it from
the agreement's committed input with exact arithmetic, and compares every value within the tolerance
frozen in the agreement. There is no user code, formula or expression: only the computations below exist.

Assurance modes: `a0-integrity` and `a1-deterministic`.

The evaluator's implementation is `src/compute.ts` (TypeScript, BigInt). The reference provider's is
`providers/reference-compute/compute.py` (Python, `fractions.Fraction`). They were written separately
from this specification. `test/cross-impl.test.ts` checks that they agree exactly on 3 reference datasets,
400 generated ones and 2 unprocessable inputs.

## Input (agreement `input`)

```json
{ "computation": "stats-v1" | "group-sum-v1", "scale": 0-8,
  "dataset": { "rows": [ { "<column>": "<decimal>" | "" | null, … } ] },
  "params": { "columns": [ … ] }  |  { "groupBy": "<column>", "sum": [ … ] } }
```

- The dataset is inline, at most 5 000 rows.
- A number is a decimal string matching `-?[0-9]{1,30}(\.[0-9]{1,8})?`. Anything else makes the input
  unprocessable.
- `""` and `null` are missing values and are skipped.
- Acceptance `{ "toleranceUnits": n }` allows each value to differ by n units in the last place at
  `scale`. The default is 0, meaning exact.

## Computations

All arithmetic is exact. Each result is rounded once, to `scale` places, half away from zero. A zero
result is unsigned.

- **`stats-v1`** (capability `compute.statistics`). For each listed column, over its present values:
  - `count`, `sum`, `min`, `max`
  - `mean`
  - `median`: the middle value, or the average of the two middle values
  - `variance`: population variance
  - `stddev`: floor(√variance) at `scale`, computed exactly as an integer square root
  - With no values, every result except `count` is `null`.
- **`group-sum-v1`** (capability `compute.aggregate`):
  - Rows with a missing `groupBy` value are `skipped`.
  - Every other row joins its exact key's group.
  - Each group has `count` and the sum of each `sum` column.
  - Groups are ordered by UTF-8 bytes of the key, which is code point order.

## Output

`results.json` is RFC 8785 canonical JSON:

```json
{ "type": "fedora.compute-results", "schemaVersion": "1.0", "computation", "scale", "inputRows", "results" }
```

The evidence `summary` is `{computation, inputRows, outputs}`, where `outputs` is the number of numeric
results: 7 per column, or one per group and sum column. `outputHash` is the sha256 of `results.json`.

## Verification

| Check | Fails when | Verdict |
| --- | --- | --- |
| `cr.results` | not JSON, too large, or off-schema | REJECT `MALFORMED_OUTPUT` |
| `cr.scope` | another computation, scale or row count | REJECT `RESULT_MISMATCH` |
| `cr.shape` | other columns, groups, counts or skipped rows | REJECT `RESULT_MISMATCH` |
| `cr.values` | any value outside the frozen tolerance (C-01) | REJECT `RESULT_MISMATCH` |
| `cr.summary` | the manifest summary or `outputHash` is wrong | REJECT `SUMMARY_MISMATCH` |
| `cr.input` | the input is outside this specification | INCONCLUSIVE `INPUT_UNPROCESSABLE` |

An ACCEPT carries `{computation, inputRows, outputs, resultsHash}`. `resultsHash` is the hash of the
evaluator's own recomputation.

## Limits

- Two computations only. Adding one is a new profile version.
- **Resource usage is not checked.** The runtime the provider declares is recorded as a claim.
- **The reference provider is first-party** (disclosed).
