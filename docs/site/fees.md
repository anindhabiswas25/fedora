---
title: Fees
lede: Three fees, fixed in the quote, paid in tUSD8.
---

# Fees

| Fee | Paid to | When |
| --- | --- | --- |
| Worker fee | Provider | On ACCEPT |
| Evaluator fee | Evaluator | On ACCEPT or REJECT |
| Platform fee | Fedora | On ACCEPT |

The evaluator is paid either way, so it gains nothing by accepting. On expiry nobody is paid and the vault gets everything back.

## Testnet defaults

On Aevum a typical job costs **0.20 tUSD8**: 0.16 worker, 0.025 evaluator, 0.015 platform. Gas is separate and paid by whoever sends each transaction.

## Units

Amounts are integers in base units (tUSD8 has 6 decimals, so 1 tUSD8 = `1000000`) and decimal strings on the wire.
