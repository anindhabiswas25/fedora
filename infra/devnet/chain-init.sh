#!/usr/bin/env bash
# Devnet chain setup for `docker compose up` (chain 31337, never Aevum). Runs once per chain:
#   1 role wallets derived from Anvil's PUBLIC development mnemonic (anyone can derive these keys: they
#     must never hold anything of value, and nothing signed here is valid on any other chain)
#   2 a mock 6-decimal stablecoin standing in for tUSD8, 1,000 units minted to the customer
#   3 JobEscrow + VaultFactory deployed by the same script and manifest as the live runbook
#   4 /devnet/chain.env (addresses) and /devnet/keys/<role> (one file per key)
# A rerun against the same chain changes nothing.
set -euo pipefail
RPC="${QDAY_RPC_URL:-http://anvil:8545}"
OUT="${DEVNET_DIR:-/devnet}"
CHAIN_ID=31337
MNEMONIC="test test test test test test test test test test test junk" # Anvil's public default
ROLES=(deployer owner agent provider externalProvider evaluator platform keeper recipient assessor customer)
cd /app

for _ in $(seq 1 60); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
[[ "$(cast chain-id --rpc-url "$RPC")" == "$CHAIN_ID" ]] || { echo "no chain $CHAIN_ID at $RPC" >&2; exit 1; }

if [[ -f "$OUT/chain.env" ]]; then
  # shellcheck disable=SC1091
  source "$OUT/chain.env"
  if [[ "$(cast code "$ESCROW_ADDRESS" --rpc-url "$RPC")" != "0x" ]]; then
    echo "devnet already deployed: escrow $ESCROW_ADDRESS"
    exit 0
  fi
  echo "the chain was reset but $OUT/chain.env remains; reset everything with: docker compose down -v" >&2
  exit 1
fi

echo "== role wallets (public development keys, chain $CHAIN_ID only)"
umask 077
mkdir -p "$OUT/keys"
{
  echo '{"note":"Anvil public development keys; chain 31337 only","wallets":{'
  for i in "${!ROLES[@]}"; do
    pk=$(cast wallet private-key --mnemonic "$MNEMONIC" --mnemonic-index "$i")
    addr=$(cast wallet address --private-key "$pk")
    printf '%s' "$pk" >"$OUT/keys/${ROLES[$i]}"
    printf '%s"%s":{"address":"%s","privateKey":"%s"}' "$([[ $i -gt 0 ]] && echo ,)" "${ROLES[$i]}" "$addr" "$pk"
    echo "  ${ROLES[$i]} $addr" >&2
  done
  echo '}}'
} >"$OUT/wallets.json"
export WALLETS_FILE="$OUT/wallets.json"
key() { cat "$OUT/keys/$1"; }
address() { cast wallet address --private-key "$(key "$1")"; }

echo "== mock stablecoin (6 decimals), 1,000 units to the customer"
TOKEN=$(cd contracts && forge create test/mocks/MockTokens.sol:MockERC20 --broadcast --rpc-url "$RPC" \
  --private-key "$(key deployer)" --json | python3 -I -c 'import json,sys;print(json.load(sys.stdin)["deployedTo"])')
cast send "$TOKEN" 'mint(address,uint256)' "$(address customer)" 1000000000 \
  --private-key "$(key deployer)" --rpc-url "$RPC" >/dev/null

echo "== deploy (scripts/deploy-contracts.sh, as on Aevum)"
CHAIN_ID="$CHAIN_ID" TOKEN_ADDRESS="$TOKEN" \
  bash scripts/deploy-contracts.sh --broadcast --local --rpc-url "$RPC" --label devnet | tail -4
MANIFEST=contracts/deployments/devnet/deployment.json
field() { python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["contracts"][sys.argv[2]][sys.argv[3]])' "$MANIFEST" "$1" "$2"; }
cp "$MANIFEST" contracts/deployments/devnet/deployment.sig.json "$OUT/"

cat >"$OUT/chain.env" <<ENV
# Fedora devnet (written by infra/devnet/chain-init.sh; chain $CHAIN_ID; not Aevum)
QDAY_RPC_URL=$RPC
CHAIN_ID=$CHAIN_ID
TOKEN_ADDRESS=$TOKEN
ESCROW_ADDRESS=$(field JobEscrow address)
VAULT_FACTORY_ADDRESS=$(field VaultFactory address)
ESCROW_START_BLOCK=$(field JobEscrow block)
PLATFORM_FEE_ADDRESS=$(address platform)
EVALUATOR_ADDRESS=$(address evaluator)
ARTIFACT_MASTER_KEY=$(openssl rand -hex 32 2>/dev/null || python3 -I -c 'import secrets;print(secrets.token_hex(32))')
ENV
cat "$OUT/chain.env" | grep -v ARTIFACT_MASTER_KEY
echo "DEVNET READY"
