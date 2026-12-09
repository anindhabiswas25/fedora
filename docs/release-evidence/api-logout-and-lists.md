# API: server-side sign-out and list endpoints (TESTED_LOCAL)

Date: 2026-12-07. Branch `platform-v2`, not committed. Running on the local devnet; the Aevum stack is unchanged.

This closes the two backend gaps the web app report (`web-app.md`):

- **Sign-out did not end the session.** Signing out cleared the browser cookie but left the API token valid.
- **Resources could not be listed.** Seven resource types could only be read one ID at a time.

## New routes

All routes are additive: nothing existing changed shape. Lists return `{ data, nextCursor }`, show the newest
first, take `limit` (1 to 100, default 25) and use an opaque `cursor`, and are scoped to the caller's
organization (`Fedora-Org` for humans in several).

| Route | Who | Scope | Filters |
| --- | --- | --- | --- |
| `POST /v1/auth/logout` | any principal | none (authenticated) | `?allSessions=true` (humans: every unexpired wallet session) |
| `GET /v1/principals` | any organization | `principals:write` | `includeRevoked` |
| `GET /v1/mandates` | customer | `quotes:read` | `status` |
| `GET /v2/quotes` | customer | `quotes:read` | `status` (incl. derived `EXPIRED`), `categoryId` |
| `GET /v2/schedules` | customer | `quotes:read` | `status` |
| `GET /v2/workflows` | customer | `quotes:read` | none |
| `GET /v2/workflow-runs` | customer | `quotes:read` | `status`, `workflowId` |
| `GET /v2/leases` | provider or buyer | `jobs:read` | `status`, `side` |
| `GET /v2/provider/services` | provider | `registry:read` | `categoryId` |

### Design decisions

- **Logout** revokes exactly the bearer token the request used. Every revocation is audited
  (`auth.token.revoked` or `auth.sessions.revoked`, with a token count).
  - A service principal can drop its own token, but `allSessions` is refused for it: service principals are
    revoked with `POST /v1/principals/{id}/revoke`.
  - `allSessions` is a query parameter, not a body field, so a plain body-less POST signs out.
- **Lists show the same values as the detail views.** Each list returns the same view as its detail route,
  or a documented subset where the detail needs extra work:
  - schedule runs, workflow steps and lease unit counts stay on the detail routes;
  - the lease units need a reconcile first.
- **`GET /v2/quotes` uses the API clock.** It filters by status with the same clock as `GET /v2/quotes/{id}`
  (`ctx.now()`, which follows chain time). A filter therefore never returns a quote whose own view says
  another status.
- **`GET /v2/provider/services` shows every version.** It returns each of the provider's own versions in
  every state (draft, qualifying, suspended, expired, retired), each with `hireable` and `notHireableReason`.
  The public `GET /v2/services` still lists hireable versions only. `loadVersions` gained an `orgId` filter
  to support this.
- **`GET /v1/principals` never returns secrets.** Its rows hold no secret or hash fields. Listing needs the
  same scope as creating and revoking.

### Indexes

`database/migrations/0012_list_indexes.sql` adds indexes only, for these lists:

- `principals (org_id, id)` where `kind = 'service'`;
- `schedules`, `workflows` and `workflow_runs` on `(org_id, id)`;
- `leases` on `(provider_org_id, id)` and on `(buyer_org_id, id)`.

Mandates, quotes and services already had `UNIQUE (org_id, id)`.

## Tests added

**`apps/orchestrator/test-integration/e2e-operations.test.ts`**

- **Lists match the database.** Quotes, schedules, workflows and workflow runs are walked page by page with
  `limit=2`. The result equals the database rows for the organization, newest first. A service principal of
  that organization gets the same quote list.
- **Filters agree with the detail routes.**
  - `status=CANCELLED` schedules and `status=FAILED` runs match their detail views.
  - Every `status` filter on quotes returns only quotes whose detail view shows that status.
  - `categoryId` filters.
- **Mandates and principals.** The mandate list contains the funded mandate. The principal list holds no
  secrets. An agent without `principals:write` gets 403.
- **Tenant isolation.**
  - A fresh customer organization sees empty lists everywhere.
  - A provider gets 403 on buyer lists.
  - A malformed cursor is ignored.
- **Logout, one token.** It revokes one token: that token gets 401, while another session of the same wallet
  still works.
- **Logout, all sessions.** `allSessions` revokes the two remaining sessions. A revoked token can't log out
  again (401). Signing in again works.
- **Logout, service principal.** A service principal's `allSessions` call gets 400. Its plain logout
  revokes its token.
- **Provider services.** `GET /v2/provider/services` equals the provider's services and versions in the
  database, with matching statuses. Every non-hireable version carries a reason. The route is provider-only.

**`apps/orchestrator/test-integration/e2e-network.test.ts`**

- **Each side sees its own leases.** The buyer's lease list equals the database. The provider side lists
  only its leases. The buyer has no provider-side leases.
- **Filters and isolation.** The `REVOKED` filter works. A stranger organization sees none.

## Commands run and results

| Command | Result |
| --- | --- |
| `pnpm infra:up` | local Postgres 55432 and Redis 56379 healthy (separate from the Aevum stack) |
| `vitest … e2e-operations.test.ts e2e-network.test.ts` | first run: 2 logout tests failed (a body-less POST was refused by the body schema). The option was moved to the query string. Lease test: added `Fedora-Org`, because both humans belong to several organizations by then. Final: 19/19 and 8/8 |
| `pnpm test:integration` | 19 files, 183 tests passed |
| `pnpm openapi:export` | `docs/openapi.yaml` regenerated (+425 lines) |
| `pnpm check` | exit 0: lint, types, 327 unit tests in 50 files (including compat-v1), vectors, forge suites, ABIs and OpenAPI up to date |

## Compatibility

There are no changes to existing routes, response shapes, v1 schemas, contracts, money types or the
compat-v1 baseline. New `/v1` routes are additive. Migration 0012 creates indexes only.

## Web app

`landing/` now uses these routes:

- the wallet, overview and request pages read `GET /v1/mandates`;
- Quotes uses `GET /v2/quotes`, with status filters;
- Workflows uses schedules, runs and definitions;
- Leases uses `GET /v2/leases`;
- Connections uses `GET /v1/principals`;
- Studio services uses `GET /v2/provider/services`.

The browser-side ID memory is removed.

Sign-out calls `POST /v1/auth/logout` before it clears the cookie. If the API can't be reached, the page says
the server session wasn't ended, instead of claiming it was.

## Limitations

- **Not on the Aevum stack.** Port 8090 still runs the previous image (`fedora:devnet`, built 2026-12-06),
  and answers 404 on the new routes. A rebuild there was not approved, so these routes run only on the local
  devnet below.
- **No server-side search.** Lists filter by the fields above only. There is no search by text or date range.
- **Sign-out is per token.** Logout revokes tokens, not wallet bindings. A wallet that signs in again gets a
  new session, by design.

## Hosted locally

The whole platform runs on this machine, on a local chain (31337) that has nothing to do with Aevum:

- **Image.** `fedora:local` was built from the working tree. It is a separate tag, so the Aevum containers and
  their `fedora:devnet` image are untouched.
- **Devnet.** `compose.yaml` (project `fedora-devnet`) runs with an override that only swaps the image tag.
  It serves Anvil on 8545 and the API on 8080, with Postgres, Redis, the indexer, orchestrator, evaluator,
  qualifier and staging fixture.
- **Existing data.** The devnet volumes still hold an earlier demo run: 3 organizations, 1 service, 2 jobs, 1
  mandate and 13 categories. `docker compose run demo` stopped at step 1 with `STATE_CONFLICT` (the service
  slug exists), so no new demo data was added and nothing was wiped.
- **Web app.** It was built with `landing/.env.local` (gitignored): API `http://127.0.0.1:8080`, chain 31337,
  RPC `http://127.0.0.1:8545`. It is served by `next start` on `http://127.0.0.1:3000`.

Smoke run through the web app's own proxy, with a fresh wallet:

| Step | Result |
| --- | --- |
| Sign in | challenge, signature, session: 201, no token in the response body |
| Create a customer workspace | 201 |
| The seven lists (mandates, quotes, schedules, workflows, runs, leases, principals) | 200 each, empty for the new workspace |
| Sign out | 204 |
| The old cookie on `/v1/me` | 401: the token was revoked on the server |

## Next unblocked step

Run the buyer flow in a browser wallet against the local devnet: mandate, request, quote, fund, verdict and
receipt. When approved, rebuild the Aevum stack to this code (migration 0012 runs on start) and repeat there.
