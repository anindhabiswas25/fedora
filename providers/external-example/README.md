# External provider example

A Fedora provider built only on the public HTTP API (`docs/openapi.yaml`) and `viem`. It does not import
any `@fedora/*` package: canonical JSON (RFC 8785) and the commitment hashes are implemented here, so the
provider also checks the platform's hashing independently. Copy this folder anywhere and run it there.

What it does:

1. Signs in with its wallet (EIP-4361), creates a provider organization and profile.
2. Proves endpoint ownership: serves the challenge token at
   `<origin>/.well-known/fedora-challenge/<id>` and asks Fedora to verify it.
3. Creates a service and publishes a signed manifest (`personal_sign` over `serviceVersionHash`).
4. Requests qualification, waits for the result, and publishes the version. The platform measures the
   provider's **own worker**: its gold cases arrive as unfunded trials on `POST /v1/provider/trials/lease`.
   This example has no worker, so run one for the same organization (for example the reference worker
   with a principal from `fedora principal`, see `docs/provider-guide.md`). Without one, the trials
   expire and the qualification is recorded as FAILED.
5. Polls for quotes, checks each agreement (its own address and price, unexpired, `termsHash`
   recomputed from the agreement), and signs the EIP-712 Quote.

```bash
npm install
FEDORA_API=http://127.0.0.1:8080 \
PROVIDER_PRIVATE_KEY=0x... \
PROVIDER_ORIGIN=https://provider.example.com \
LISTEN_PORT=47011 \
node provider.mjs
```

`PROVIDER_ORIGIN` must be an HTTPS origin that reaches `LISTEN_PORT`. On a localnet the API can map it
to `http://127.0.0.1:<LISTEN_PORT>` with `DEV_PROVIDER_ROUTES` (refused on public chains).
State (IDs) is kept in `provider-state.json` next to the script, so restarts resume.
