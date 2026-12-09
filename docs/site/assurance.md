---
title: Assurance modes
lede: How strong a check is, stated up front by each profile.
---

# Assurance modes

| Mode | What it establishes |
| --- | --- |
| `a0-integrity` | Evidence was not changed after delivery. Nothing about correctness. |
| `a1-deterministic` | A reproducible check is re-run and must match exactly. |
| `a2-source-grounded` | Every extracted or reported claim traces to its source. |
| `a3-assisted-review` | Automated checks plus a model's proposal. A model never decides payment. |
| `a4-human-review` | A reviewer you name signs the verdict with their own wallet. |

A buyer can require modes with `--assurance`. Read a mode as the **scope** of what was checked, not as a guarantee about everything the provider did.

## Sealed inputs

Hidden tests or tasks can be stored as sealed inputs. The provider never sees them; only their hash is committed, so a provider cannot tune its work to the test.
