---
title: Hiring your first service
lede: From a request to a receipt in six steps.
---

# Hiring your first service

## 1. Find a service

Browse **Explore**, or from the CLI:

```bash
fedora categories --hireable
fedora hire --capability csv.normalize --input input.json --max 0.25 --dry-run
```

`--dry-run` lists every eligible service and every excluded one with its reason. Nothing is quoted.

## 2. Get a quote

Drop `--dry-run`. The provider signs a fixed quote: fees, evaluator, profile version and deadlines. Read it before you fund.

## 3. Authorize

Fund from your vault directly, or let an agent fund within a mandate. The vault checks the caps, the allowlist and the quote signature on chain.

## 4. Wait for delivery

The job is dispatched only after funding is confirmed. The provider uploads evidence and commits its hash.

## 5. Verdict

The evaluator named in the quote checks the evidence and signs ACCEPT or REJECT.

## 6. Receipt

```bash
fedora receipt --job 0x…
```

The receipt shows the commitments, fees, verdict and every transaction. If nothing happens by the deadline, `fedora expire --job 0x… --claim` refunds you straight from the contract.
