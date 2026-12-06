# One image for every Fedora process (API, indexer, orchestrator, evaluator, qualification runner,
# provider worker, signer, CLI) plus Foundry for the local chain. Node runs the TypeScript sources directly.
#   docker compose up -d --wait      (see compose.yaml)
FROM node:24-bookworm-slim

ARG FOUNDRY_VERSION=v1.8.3
ARG TARGETARCH=amd64
# The Solidity compiler pinned in contracts/foundry.toml, fetched once and checked against the SHA-256
# published at binaries.soliditylang.org/linux-amd64/list.json (forge would otherwise download it itself).
ARG SOLC_BUILD=solc-linux-amd64-v0.8.37+commit.f401782d
ARG SOLC_SHA256=5de843c2c93563cc66425c99a4fb13fdbf32b4c4ae07469480faaf126e14404a
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl python3 git \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL "https://github.com/foundry-rs/foundry/releases/download/${FOUNDRY_VERSION}/foundry_${FOUNDRY_VERSION}_linux_${TARGETARCH}.tar.gz" \
    | tar -xz -C /usr/local/bin forge cast anvil \
 && forge --version \
 && curl -fsSL --retry 5 --retry-all-errors --connect-timeout 20 -o /usr/local/bin/solc \
    "https://binaries.soliditylang.org/linux-amd64/${SOLC_BUILD}" \
 && echo "${SOLC_SHA256}  /usr/local/bin/solc" | sha256sum -c - \
 && chmod +x /usr/local/bin/solc && solc --version
# Foundry uses this compiler (it matches solc_version) and never downloads one.
ENV FOUNDRY_SOLC=/usr/local/bin/solc FOUNDRY_OFFLINE=true

WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps apps
COPY packages packages
COPY providers providers
COPY fixtures fixtures
COPY categories categories
COPY contracts/package.json contracts/package.json
RUN pnpm install --frozen-lockfile

COPY contracts contracts
RUN cd contracts && forge build
COPY . .

# Never run as root inside the stack.
RUN mkdir -p /devnet /chain /data/artifacts && chown -R node:node /app /devnet /chain /data
USER node
