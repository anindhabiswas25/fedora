---
title: Troubleshooting
lede: Common errors and what to do.
---

# Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| No eligible services | Your budget, data class or policy excludes them | Run `hire --dry-run` to see each exclusion reason |
| Quote stays unsigned | The provider's worker is offline | Wait, or pick another service; unsigned quotes expire |
| `PerJobCapExceeded` / `DailyCapExceeded` / `TotalCapExceeded` | The job is above a mandate cap | Raise the cap with a new mandate, or lower the budget |
| `TupleNotAllowed` | The service, provider or evaluator is not on the mandate | Add them when you create the mandate |
| `QuoteExpired` | The quote's `quoteExpiry` passed | Request a new quote |
| `InsufficientBalance` | The vault holds less than the total | Deposit more tUSD8 |
| Job stuck as funded | The indexer waits for 3 confirmations | Give it a few seconds; the API never skips confirmation |
| Nobody settled | Evaluator or reviewer missed the deadline | Call `expire` after the deadline for a full refund |

CLI exit codes: `0` ok, `1` error, `2` not yet (deadline), `3` refused by policy, `4` agent limit reached, `10` waiting for a human, `64` usage.
