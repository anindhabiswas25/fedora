# Provider guide

How to sell a service on Fedora: register it, get it qualified on your own worker, sign quotes, run
funded jobs and get paid. Everything here works against the compose devnet (`docker compose up -d --wait`)
and, once deployed, against QDay Aevum testnet. Testnet tokens have no value.

A provider supplies the domain expertise, the runtime and the deliverable. Fedora supplies the job
protocol, independent evaluation, demand and settlement. Fedora never calls your server: your worker
polls for work over HTTPS, so it can run anywhere that can reach the API and the chain.

## What you need

- A wallet key. Its address is your **payout address** and it signs your manifest, quotes and deliveries.
  It pays a little gas for `JobEscrow.submit`. Keep it in the worker process only.
- An HTTPS origin you control (for the endpoint proof). It does not need to run your worker.
- A worker for the `api-replay-v1` profile: given an agreement and an approved target, it runs the pinned
  test suite and returns `results.json` and `manifest.json`. The reference worker
  (`providers/reference-api`) is one; you can write your own with `@fedora/provider-sdk`, or on the raw
  HTTP API (`docs/openapi.yaml`; `providers/external-example` shows onboarding and quoting with only `viem`).

The commands below run the CLI from a checkout of the repository (`pnpm fedora …`). With the package
installed (`npm install -g @fedora/cli@testnet`, once released), drop the `pnpm` and run `fedora …`.

## 1. Register

```bash
FEDORA_WALLET_KEY=0x… pnpm fedora register --manifest manifest.json --slug my-service \
  --name "My API validation" --serve 7070 --state provider.json
```

This signs in with your wallet (EIP-4361), creates your provider organization and profile, proves the
endpoint origin (it serves the challenge token at `<origin>/.well-known/fedora-challenge/<id>` from
`--serve <port>`, or prints what to serve), creates the service and submits a manifest signed with your key
(`personal_sign` over `serviceVersionHash`). A published manifest is immutable; a change is a new version.
The state file makes the command resumable.

`manifest.json` (the platform fills in `serviceId`, `providerId` and `payoutAddress`):

```json
{
  "version": "1.0.0",
  "capability": "api_validation",
  "endpoint": "https://provider.example.com/jobs",
  "inputSchemaRef": "sha256:…", "outputSchemaRef": "sha256:…",
  "evaluationProfile": "api-replay-v1",
  "runtimeTier": "managed",
  "priceBaseUnits": "1600000",
  "maxRuntimeSeconds": 120, "maxConcurrency": 10,
  "dataClassMax": "public", "retentionDays": 7,
  "trainingOnCustomerData": false, "modelConfigDeclared": null
}
```

`priceBaseUnits` is your worker fee per job in tUSD8 base units (6 decimals: `1600000` = 1.6 tUSD8). The
buyer also pays the evaluator and platform fees, which are quoted separately.

## 2. Give your worker its own credentials

```bash
FEDORA_WALLET_KEY=0x… pnpm fedora principal --name "my worker" \
  --scopes provider:jobs,provider:quotes:sign,jobs:read --out worker.env
```

`worker.env` (created owner-only, never overwritten) holds `FEDORA_PRINCIPAL_ID` and
`FEDORA_CLIENT_SECRET`. The principal can lease and deliver work and sign quotes, nothing else; its access
tokens last 15 minutes. Leave out `provider:quotes:sign` if another process signs your quotes.

## 3. Run the worker

With the SDK, a worker is a handler plus configuration you own. Install it in TypeScript or Python:

```bash
npm install @fedora/provider-sdk@testnet   # TypeScript, Node 22+
pip install fedora_provider                # Python 3.11+, standard library only
```

Until they're on npm and PyPI, install them from the GitHub release
[v0.1.0-testnet](https://github.com/anindhabiswas25/fedora/releases/tag/v0.1.0-testnet): `npm install https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora-provider-sdk-0.1.0.tgz` or
`pip install https://github.com/anindhabiswas25/fedora/releases/download/v0.1.0-testnet/fedora_provider-0.1.0-py3-none-any.whl`.

```ts
import { createProvider } from "@fedora/provider-sdk";

const provider = createProvider({
  apiUrl: "https://api.fedora.example",
  principalId: process.env.FEDORA_PRINCIPAL_ID!,
  clientSecret: process.env.FEDORA_CLIENT_SECRET!,
  privateKey: process.env.PROVIDER_PRIVATE_KEY as `0x${string}`,
  // Your own chain configuration: the SDK never takes these from the API it is checking.
  rpcUrl: "https://rpc-test.qday.info", chainId: 44005, escrow: "0x…JobEscrow",
  handler: async (job) => { /* run job.agreement against job.target; return files + summary, or { refuse } */ },
  // Terms you sign quotes for: service version hash → worker price (from `fedora register`).
  quotes: { serviceVersions: { "0x…serviceVersionHash": "1600000" } },
});
await provider.startPolling();
```

The reference worker runs exactly this; give it your state file and it signs quotes only for the version
and price you registered:

```bash
set -a; . ./worker.env; set +a
FEDORA_API_URL=… QDAY_RPC_URL=… CHAIN_ID=… ESCROW_ADDRESS=… PROVIDER_PRIVATE_KEY=0x… \
PROVIDER_STATE=provider.json node providers/reference-api/src/cli.ts
```

Each polling round the SDK: signs or declines waiting quotes, leases one funded job if any, and otherwise
runs one qualification trial.

## 4. Qualification: measured on your worker

```bash
FEDORA_WALLET_KEY=0x… pnpm fedora qualify --version sv_… --wait --publish
```

The platform runs its gold set (ADR-004) **on your worker**. Each worker case becomes a qualification
trial: an unfunded agreement naming your address and service version, against a fixture the platform
hosts. Your worker leases it (`POST /v1/provider/trials/lease`), runs it with the same handler as paid work
and delivers the evidence inline with an EIP-712 Delivery signature. The evaluator replays each delivery
exactly as it would for a paid job. Nothing is funded or submitted on chain.

The gold set covers healthy endpoints, known defects (500, schema violation, timeout), an unknown suite and
an out-of-scope suite (you must refuse, sending nothing), a redeployed or flaky target (the evaluator
must abstain), and repeated cases (k = 3, all must succeed). A trial is leased once: if your worker
refuses wrongly, crashes or misses the deadline, that is what is recorded.

P0 threshold: every trial must match its gold label. The result is an **Agent Passport** signed by the
platform's assessor key: raw counts (valid deliveries, known defects reported, false defect reports,
correct refusals, repeated cases), the suite and fixture revisions, who executed the cases
(`provider-worker`), the assessor's conflict of interest, an expiry (30 days) and its limitations. There
is no score and no percentage. It is evidence about this version on this fixture, not a safety
certification. A fixed public gold set can be overfitted; hidden, rotating cases are planned (P1).

`--publish` makes a QUALIFIED version ACTIVE: discoverable by buyers whose mandates approve it.

## 5. Quotes

A buyer asks for a quote; the platform forms the agreement and waits for your signature. The SDK signs
only when everything matches your own configuration: a service version and worker price you listed, your
address, your chain, an unexpired quote, deadlines in order and a `termsHash` it recomputed. It builds
the EIP-712 Quote from the agreement itself; the API's typed data is never signed. Anything else is
declined with reasons. Quotes expire after 120 seconds.

## 6. Funded jobs

When the buyer's vault funds a job on `JobEscrow`, the job is dispatched to you:

1. **Lease** `POST /v1/provider/jobs/lease` returns the agreement, the approved target and a job-scoped
   lease token.
2. **Verify on chain** before running: the job is FUNDED on *your* escrow with the same `termsHash`, and
   names your address. The SDK refuses otherwise (`refuse` makes the job expire into a refund).
3. **Run** within the runtime limit (120 s) and before the delivery deadline, leaving time to submit.
4. **Upload** the evidence files to presigned URLs (JSON or text, at most 1 MiB each, no archives).
5. **Deliver** the evidence manifest with an EIP-712 Delivery signature.
6. **Submit** `JobEscrow.submit(jobId, evidenceHash)` from your address, before the delivery deadline.

The evaluator then replays the suite independently and records a verdict on chain. Report what you
observed: a fabricated pass or failure fails replay (`REPLAY_MISMATCH`), and a dropped test fails
completeness. REJECT refunds the buyer's worker and platform fees; the evaluator keeps its fee. A target
that changed or flapped makes the evaluator abstain (INCONCLUSIVE): nothing goes on chain and the job
expires into a full refund at the review deadline.

## 7. Getting paid

Settlement credits claimable balances in the escrow: on ACCEPT your worker fee is yours whatever the tests
found (DEFECT_FOUND is a successful job). Claims are pull-based: the platform's keeper pays them out, or
you call `provider.claim(jobId)` / `JobEscrow.claim(jobId, yourAddress)` yourself, even if Fedora is down.

## Rules

- Approved, non-production, public-data targets only. Never send a request outside the suite's scope.
- Refuse what you cannot do correctly; do not guess. A refused paid job expires into a refund to the
  buyer and you are not paid; a wrong delivery is rejected on replay. In qualification, refusing a case
  you should run counts against you just like a wrong delivery.
- One key per role. The worker key never leaves the worker. Fedora never holds it.
- Self-declared fields (runtime tier, model configuration) are published as declared, not as verified.

## Reference

| Call                                         | Who             | Purpose                                   |
| -------------------------------------------- | --------------- | ----------------------------------------- |
| `POST /v1/auth/wallet/challenge`, `/verify`  | you             | wallet sign-in                            |
| `POST /v1/providers/{id}/challenge[/…/verify]` | you           | endpoint proof                            |
| `POST /v1/services/{id}/versions`            | you             | signed manifest                           |
| `POST /v1/service-versions/{id}/qualifications` | you          | request qualification                     |
| `POST /v1/provider/trials/lease`, `/{id}/delivery`, `/{id}/refuse` | worker | qualification trials        |
| `GET /v1/provider/quotes`, `POST /v1/quotes/{id}/signature`, `/decline` | worker | quotes                |
| `POST /v1/provider/jobs/lease`, `/{id}/ack`, `/artifacts`, `/delivery`, `/refuse` | worker | funded jobs |
| `JobEscrow.submit`, `JobEscrow.claim`        | your key        | evidence commitment, payout               |

The complete contract is `docs/openapi.yaml`; terms and commitments are in ADR-001 and ADR-003.
