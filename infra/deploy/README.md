# Hosting Fedora on one small server

The hosted testnet instance runs from this folder: the full platform on QDay Aevum testnet (chain 44005), on a
single small VPS, behind the host's nginx with a Let's Encrypt certificate. Only the web app is published; the
API stays on the internal Docker network, as in the local setup.

| File | What it is |
|---|---|
| [`Dockerfile.runtime`](Dockerfile.runtime) | Slim image for every platform process (API, indexer, orchestrator, evaluator, qualifier, provider worker, fixture). Same commands as the root `Dockerfile`, without Foundry, solc, the linter, the web app or local state: about 0.8 GB instead of 2.7 GB. |
| [`Dockerfile.web`](Dockerfile.web) | The web app (`landing/`) as a Next.js standalone server, with the docs it renders. Shares its base layer with the runtime image. |
| [`compose.hosted.yaml`](compose.hosted.yaml) | The stack: Postgres, Redis, the platform processes, the reference provider worker and the web app on `127.0.0.1:3150`. Logs are capped (2 × 10 MB per service). |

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
docker compose up -d --wait
```

Then point a reverse proxy at `127.0.0.1:3150` and add a certificate (for example `certbot --nginx`). For wallet
sign-in, add the site's origin to the allowed domains of your Privy app.

Run only one instance of the platform per key set: two orchestrators, evaluators or provider workers with
the same keys would race each other on chain.
