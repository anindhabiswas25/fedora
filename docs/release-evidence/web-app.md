# Web app: public site and workspace on the landing design (TESTED_LOCAL)

Date: 2026-12-07. Branch `platform-v2`, not committed.

The web app in `landing/` now covers the public site and the signed-in workspace from
`Fedora_UX_PRD_v1.md`. It reuses the landing page's own visual system (tokens, type and components) and
calls the real API. It is **TESTED_LOCAL**: built, type-checked, and exercised against the local Aevum API
stack through its own proxy with a real wallet signature. No on-chain transaction was sent from the web app,
so the funding, mandate and verdict-signing flows have not run end to end in a browser wallet yet.

## How it is wired

- **Public pages** read `landing/data/catalog.json`, generated from
  `docs/release-evidence/aevum-registry-snapshot.json` and `@fedora/catalog` by
  `packages/catalog/src/export-web.ts`. The root scripts are `pnpm catalog:web` and `pnpm catalog:web:check`.
  Pages show the time the snapshot was taken.
- **Docs** are rendered from `docs/` by a React-element Markdown renderer, which never injects HTML.
  `key-inventory.md` is deliberately excluded.
- **Sign-in:** the wallet signs the API's challenge. The API token is stored only in an http-only,
  SameSite=Strict cookie and never reaches page scripts.
- **API calls:** every call goes through `app/api/fedora/[...path]`.
  - Only `/v1` and `/v2` paths are forwarded.
  - A mutation needs `x-fedora-client: web` and a same-origin `Origin`.
  - The body is capped at 256 KB.
  - `Fedora-Org` is validated. Artifact downloads are forced to be attachments with a sandbox CSP.
- **Wallet:** EIP-1193 only. The app refuses any transaction with native value.
  - Before funding, the prepared `fundJob` transaction is checked against the quote: job ID, chain, vault
    destination and value.
  - Only the mandate's agent can send it.
  - A pending hash is never re-sent.
  - Viem-style EIP-712 data gets its `EIP712Domain` type added for wallets.

## Route inventory (UX PRD page IDs)

| PRD | Route | Wired to |
| --- | --- | --- |
| P01 | `/` | landing (links now point to real routes) |
| P02 | `/marketplace` | catalog snapshot; filters q, family, assurance, runtime, hireable or all |
| P03 | `/marketplace/categories/[categoryId]` | catalog snapshot |
| P04 | `/marketplace/services/[serviceId]` | catalog snapshot, profile input schema |
| P05 | `/marketplace/providers/[providerId]` | catalog snapshot |
| P06 | `/marketplace/compare?ids=` | catalog snapshot |
| P07 | `/trust/passports/[passportId]` | catalog snapshot |
| P08 | `/how-it-works` | static; the fee example is the last Aevum quote, linked to its report |
| P09 | `/developers` | static (packages, CLI and MCP tools as they exist in the repo) |
| P10 | `/enterprise` | static |
| P11 | `/docs`, `/docs/[...slug]` | `docs/` and `openapi.yaml` |
| P12 | `/status` | live `GET /healthz` per request, plus catalog labels; no uptime claims |
| P13 | `/help`, `/legal/{terms,privacy,testnet}` | static; legal pages are marked as unreviewed drafts |
| A01 | `/sign-in` | `/v1/auth/wallet/challenge` and `/verify` (through `/api/session`) |
| A02 | `/onboarding` | `POST /v1/organizations` |
| A03 | `/app` | `/v1/me`, `/v2/invitations` (accept or decline) |
| A04 | `/app/w/[ws]/overview` | `/v2/jobs`, `/v2/funding-requests`, `/v2/reviews`, mandates |
| A05 | `…/notifications` | no backend; the page says so and links to the live pages |
| A06, A07 | `…/settings`, `…/settings/modes` | session, memberships |
| A08 | `…/support` | no support desk; the page says so |
| B01 | `…/explore` | `/v2/categories`, `/v2/services` (live, includes granted private services) |
| B02 | `…/request/new` | form generated from the profile schema, plus a JSON editor; `/v2/intents/normalize`, `POST /v2/quotes` |
| B03, B04 | `…/requests/[quoteId]` | `/v2/quotes/{id}` (polled), `/v2/jobs/prepare`, wallet `fundJob`, `/v2/jobs/{id}/fund` |
| B05, D09 | `…/jobs`, `…/studio/jobs` | `/v2/jobs` (status filter, cursor) |
| B06 | `…/jobs/[jobId]` | `/v2/jobs/{id}`, `/receipt`, `/v2/quotes/{id}`; tabs for overview, activity, deliverables, evaluation, payments and agreement |
| B07 | `…/jobs/[jobId]/evidence/[name]` | `/artifacts`, `/artifacts/{name}/url`; sha256 is checked in the browser; text-only preview |
| B08 | `…/jobs/[jobId]/receipt` | `/v2/jobs/{id}/receipt` |
| B09 | `…/approvals` | `/v2/funding-requests` |
| B11 | `…/wallet` | `GET /v1/mandates` (added in `api-logout-and-lists.md`) |
| B14 | `…/mandates/[mandateId]` | `/v1/mandates/{id}`, `/sync`, `/revoke` with owner transactions |
| B15 | `…/mandates/new` | `/v2/services`, `/v1/mandates/prepare`, owner transactions, `/sync` |
| B16, D12 | `…/connections` | `POST /v1/principals` (secret shown once), `/revoke` |
| D01 | `…/studio` | `/v2/provider/quotes`, `/v2/jobs?status=FUNDED` |
| D02 | `…/studio/profile` | `POST /v1/providers` |
| D04, D05 | `…/studio/services` | `/v2/categories`, `POST /v2/services` |
| D06, D08 | `…/studio/services/[id]` | `/v2/service-versions/{id}`, `/qualifications`, `/publish` |
| D09 | `…/studio/quotes` | `/v2/provider/quotes`; signed with the payout wallet in EIP-712, then `/signature`; `/decline` |
| D11 | `…/studio/earnings` | summed from the receipts of the 25 most recent COMPLETED jobs (claims with role `provider`) |
| E01, E02 | `…/evaluate` | `/v2/evaluators`; register with an EIP-191 proof of the key |
| E04, E06 | `…/reviews`, `…/reviews/[id]` | `/v2/reviews`, `/draft`, the reviewer wallet signs in EIP-712, then `/decision` |
| F01, F03, F04 | `…/workflows`, `…/workflows/runs/[id]`, `…/workflows/schedules/[id]` | `/v2/workflow-runs/{id}` (+ advance), `/v2/schedules/{id}` (+ tick, pause, resume, cancel) |
| F05 | `…/entitlements`, `…/entitlements/[id]` | `/v2/leases/{id}` (+ accept, decline, revoke) |
| G01 | `…/organization` | memberships |
| G02 | `…/organization/members` | `GET`/`PUT /v2/members`, `DELETE /v2/members/{id}` |
| G03 | `…/organization/policy` | `GET`/`PUT /v2/policy` |
| G07 | `…/organization/audit` | `/v1/audit/events` (decision filter, cursor) |
| G08 | `…/organization/billing` | no billing system; the page says fees settle per job in escrow |

**Not built, because there is no backend for them:**

| PRD | Page | Gap |
| --- | --- | --- |
| B10 | Approval detail | covered by B03 |
| B12 | Funds movement | |
| B13 | Transaction history | no list endpoint |
| B17 | Disputes | |
| B18 | Saved requests | no drafts API |
| D03 | Agent identities | |
| D07 | Playground | |
| D10 | Delivery submission | done from the provider SDK by design |
| D13 | Performance | |
| E03 | Assignment queue | |
| E05 | Evaluator fees | |
| F02 | Workflow builder | creation is SDK or API only; the page says so |
| F06 | Lease purchase | |
| G04 | Budgets | |
| G05 | Private marketplace admin | |
| G06 | Gateway and connectors | |

The B02 natural-language assistant is not wired. The Step 10 planner has no HTTP route, so the request page
offers keyword suggestions from the catalog's own words and labels them as not AI.

## Commands run and results

| Command | Result |
| --- | --- |
| `cd landing && npx tsc --noEmit -p .` | clean |
| `cd landing && npm run build` | 94 pages generated, no warnings (the two file-tracing warnings in `lib/docs.ts` were fixed with `turbopackIgnore`) |
| `next start` + curl over 19 public and app routes | 200 everywhere; 404 for `/legal/nope` and an unknown path |
| Proxy guards | unauthenticated GET → 401 `AUTH_REQUIRED`; POST without the client header → 403; `/v3/...` → 404; bad address on challenge → 400 |
| Signed-in run (fresh in-memory wallet, local API on 8090) | challenge, signature, verify → 201 with no token in the body and an http-only cookie; `/v1/me` 200; `POST /v1/organizations` 201 (customer, owner); 200 on `/v2/categories?hireable=true` (8), `/v2/services`, `/v2/jobs`, `/v2/funding-requests`, `/v2/reviews`, `/v2/policy` (v0), `/v2/members` (1), `/v1/audit/events`, `/v2/evaluators`; `/v2/intents/normalize` 200 |
| `pnpm catalog:web:check` | `landing/data/catalog.json is current` |
| `pnpm check` | exit 0: biome, types, 327 unit tests in 50 files, golden vectors, forge suites, opcodes, ABIs and OpenAPI up to date |

The signed-in run left one test principal and one customer organization named "web e2e test" in the local
API database. No chain transaction was sent. No transaction hashes are claimed here.

## Compatibility

No API, contract, schema or v1 route changed. The only repository changes outside `landing/` are:

- `packages/catalog/src/export-web.ts` (new);
- two root scripts in `package.json`;
- `!landing` in `biome.json`.

The compat-v1 suite runs inside `pnpm check` and passed.

## Limitations and trust assumptions

- **Sign-out and lists: fixed in a follow-up.** The two gaps first found here are closed by
  `api-logout-and-lists.md`: sign-out didn't end the API session, and seven resource types couldn't be listed.
  The web app now uses `POST /v1/auth/logout` and the new list routes. They are not yet on the Aevum stack,
  which needs a redeploy.
- **Buyer journey run on Aevum (2026-12-10).** Sign-in, workspace, mandate creation, request, quote, funding,
  verdict, receipt and sign-out ran in a browser on testnet with real transactions: see `aevum-web-e2e.md`.
  Not yet run in a browser: mandate revoke, reviewer verdicts, provider quote signing and evaluator
  registration.
- **The wallet can't add the chain on its own.** It adds QDay only if `NEXT_PUBLIC_QDAY_RPC_URL` is set.
  Otherwise the user must add the network themselves.
- **Publishing a version needs the SDK.** Service version publication needs a manifest signed with the payout
  key, so it stays in the plugin SDK and CLI.
- **The public catalog can lag.** It is a snapshot. Re-run `pnpm catalog:web` after a registry change.
- **Image rights are unconfirmed.** The hero illustrations (`landing/public/assets/hero-illustration-*.webp`)
  have no recorded origin, and the app began as a port of another company's page. Unused third-party token
  logos remain in `landing/public/assets/tokens/`. Both need a decision before anything is published.
- **Legal pages are unreviewed drafts.** There is no contact channel, SLA or support desk, and the pages say so.

## Next unblocked step

1. Run the buyer flow in a browser wallet on Aevum: create a mandate, request, quote, fund, verdict, receipt.
   Record the real transaction hashes in an update to this report.
2. Redeploy the Aevum stack so it serves the logout and list routes (`api-logout-and-lists.md`).
