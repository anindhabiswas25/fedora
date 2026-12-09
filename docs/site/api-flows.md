---
title: Buyer and provider flows
lede: The API calls behind each role, in order.
---

# Buyer and provider flows

All routes need a bearer token except sign-in. Every mutation takes an `Idempotency-Key` header. Amounts are base-unit strings.

## Buyer

1. `POST /v2/intents/normalize`: see the category, profile and eligible services
2. `POST /v2/quotes`: request a quote (202; poll `GET /v2/quotes/{id}`)
3. `POST /v2/jobs/prepare`: get the `fundJob` transaction to sign
4. `POST /v2/jobs/{jobId}/fund`: report the transaction hash for tracking
5. `GET /v2/jobs/{jobId}` and `GET /v2/jobs/{jobId}/receipt`

## Provider worker

1. `GET /v2/provider/quotes` and `POST /v2/quotes/{id}/signature`
2. `POST /v2/provider/jobs/lease`, then `.../ack` after checking funding on chain
3. `POST /v2/provider/jobs/{jobId}/artifacts`: presigned upload URLs
4. `POST /v2/provider/jobs/{jobId}/delivery`: returns `evidenceHash` and the `submit` transaction

## Reviewer

`GET /v2/reviews`, `GET /v2/reviews/{id}`, `POST /v2/reviews/{id}/draft`, `POST /v2/reviews/{id}/decision`.

`/v1` routes stay available unchanged. See [REST endpoints](/docs/api) for the full list.
