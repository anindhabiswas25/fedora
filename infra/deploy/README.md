# Hosting Fedora on one small server

The hosted testnet instance runs from this folder: the full platform on QDay Aevum testnet (chain 44005), on a
single small VPS, behind the host's nginx with Let's Encrypt certificates. The web app and the API are each
published on their own HTTPS address; the API enforces sign-in itself, and the proxy adds a per-IP rate limit.

| File | What it is |
|---|---|
| [`Dockerfile.runtime`](Dockerfile.runtime) | Slim image for every platform process (API, indexer, orchestrator, evaluator, qualifier, provider worker, fixture). Same commands as the root `Dockerfile`, without Foundry, solc, the linter, the web app or local state: about 0.8 GB instead of 2.7 GB. |
| [`Dockerfile.web`](Dockerfile.web) | The web app (`landing/`) as a Next.js standalone server, with the docs it renders. Shares its base layer with the runtime image. |
| [`compose.hosted.yaml`](compose.hosted.yaml) | The stack: Postgres, Redis, the platform processes, the reference provider worker, the web app on `127.0.0.1:3150` and the API on `127.0.0.1:8190`. Logs are capped (2 × 10 MB per service). |

Measured on the hosted instance: about 0.7 GB of memory and 1 GB of disk for the whole stack.

## Deploy

On a machine with the repository and Docker:

```bash
docker build -f infra/deploy/Dockerfile.runtime -t fedora:runtime .
docker build -f infra/deploy/Dockerfile.web -t fedora-web:runtime \
  --build-arg NEXT_PUBLIC_PRIVY_APP_ID=<your Privy app id> .
docker save fedora:runtime fedora-web:runtime | gzip -1 | ssh <server> docker load
```

On the server, in an owner-only folder (for example `/opt/fedora`, mode `700`):

```bash
cp compose.hosted.yaml compose.yaml
# secrets/aevum: the keys and chain settings from `bash infra/aevum/prepare.sh` (owner-only, never in git)
# secrets/provider: only what the reference provider needs, so its container never sees the platform keys
mkdir -p secrets/provider/keys && cp secrets/aevum/{chain.env,runner.env,live-step7.json} secrets/provider/ \
  && cp secrets/aevum/keys/provider secrets/provider/keys/
printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env && chmod 600 .env
echo 'PUBLIC_API_URL=https://<api address>' >> .env   # the API's public address, used in artifact links
printf 'AUTH_DOMAIN=<site host>\nAUTH_URI=https://<site host>\n' >> .env   # named in the wallet sign-in message
docker compose up -d --wait
```

Then point a reverse proxy at `127.0.0.1:3150` (web) and `127.0.0.1:8190` (API), with certificates (for example
`certbot --nginx`). The API has no rate limit of its own, so add one in the proxy; the hosted instance uses
`limit_req` at 10 requests per second per IP (burst 40) and a 2 MB body limit (artifacts are at most 1 MB). For
wallet sign-in, add the site's origin to the allowed domains of your Privy app, and use a real domain:
wallets such as MetaMask flag IP-mapped hostnames (for example `*.sslip.io`) as possible phishing.

Clients then use the API address: `FEDORA_API_URL=https://<api address> fedora categories --hireable`.

Run only one instance of the platform per key set: two orchestrators, evaluators or provider workers with
the same keys would race each other on chain.
