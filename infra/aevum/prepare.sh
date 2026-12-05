#!/usr/bin/env bash
# Prepares .secrets/aevum/ for compose.aevum.yaml: the platform on QDay Aevum testnet (chain 44005).
#   bash infra/aevum/prepare.sh
# Reads the role wallets in .secrets/wallets.json and the signed deployment manifest in
# contracts/deployments/44005/. Writes, owner-only and never committed (.secrets/ is gitignored):
#   chain.env     chain, token and contract addresses, the evaluator address, ARTIFACT_MASTER_KEY
#   keys/<role>   one private key per role that signs (the compose services each load only their own)
# The assessor key (signs passports, off-chain only) and the artifact key are generated once and kept.
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck disable=SC1091
source scripts/lib/wallets.sh
MANIFEST=contracts/deployments/44005/deployment.json
[[ -f "$MANIFEST" ]] || { echo "no $MANIFEST: deploy first (docs/step-2-money-layer.md)" >&2; exit 1; }
OUT=.secrets/aevum
umask 077
mkdir -p "$OUT/keys"

# field <key> [<key>...]: one value from the manifest, by key path.
field() { python3 -I -c 'import json,sys
v=json.load(open(sys.argv[1]))
for k in sys.argv[2:]: v=v[k]
print(v)' "$MANIFEST" "$@"; }
ESCROW="$(field contracts JobEscrow address)"
FACTORY="$(field contracts VaultFactory address)"
START="$(field contracts JobEscrow block)"
[[ "$(field chainId)" == "44005" ]] || { echo "manifest is not for chain 44005" >&2; exit 1; }

# Role keys. `customer` is the owner wallet (it holds the tUSD8 and owns the vault).
for pair in evaluator:evaluator keeper:keeper agent:agent provider:provider customer:owner; do
  wallet_field "${pair#*:}" privateKey >"$OUT/keys/${pair%%:*}"
done
[[ -s "$OUT/keys/assessor" ]] || cast wallet new --json | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["data"][0]["private_key"])' >"$OUT/keys/assessor"
[[ -s "$OUT/artifact.key" ]] || printf '0x%s\n' "$(openssl rand -hex 32)" >"$OUT/artifact.key"

cat >"$OUT/chain.env" <<EOF
QDAY_RPC_URL=https://rpc-test.qday.info
CHAIN_ID=44005
EXPLORER_URL=https://explorer-test.qday.info
TOKEN_ADDRESS=$(field token)
ESCROW_ADDRESS=$ESCROW
VAULT_FACTORY_ADDRESS=$FACTORY
ESCROW_START_BLOCK=$START
PLATFORM_FEE_ADDRESS=$(field platformFeeRecipient)
EVALUATOR_ADDRESS=$(wallet_field evaluator address)
ARTIFACT_MASTER_KEY=$(cat "$OUT/artifact.key")
EOF
chmod -R go-rwx "$OUT"
echo "prepared $OUT for chain 44005: escrow $ESCROW, factory $FACTORY, indexing from block $START"
echo "assessor (passport signer): $(cast wallet address --private-key "$(cat "$OUT/keys/assessor")")"
