#!/usr/bin/env bash
# Local development chain for Fedora: a standalone Anvil node with a mock 6-decimal stablecoin in place
# of tUSD8, the role wallets funded, JobEscrow + VaultFactory deployed by the same scripts as the live
# runbook, and the smoke jobs run. The node keeps running afterwards for local development.
#
#   bash scripts/localnet.sh            # start a fresh node, deploy, run the smoke jobs
#   bash scripts/localnet.sh stop       # stop the node
#
# Chain id is 31337, not 44005, so nothing signed here (quotes, verdicts, the manifest) is valid on Aevum.
# Outputs: contracts/deployments/localnet/deployment.json and .localnet/env (addresses for apps and tests).
set -euo pipefail
source "$(dirname "$0")/lib/wallets.sh"
cd "$FEDORA_ROOT"

PORT="${LOCALNET_PORT:-8545}"; RPC="http://127.0.0.1:$PORT"; LABEL="localnet"; CHAIN_ID=31337
STATE_DIR="$FEDORA_ROOT/.localnet"; PIDFILE="$STATE_DIR/anvil.pid"

stop_node() {
  if [[ -f "$PIDFILE" ]] && kill "$(cat "$PIDFILE")" 2>/dev/null; then echo "localnet stopped"; fi
  rm -f "$PIDFILE"
}
if [[ "${1:-}" == "stop" ]]; then stop_node; exit 0; fi
[[ $# -eq 0 ]] || { echo "usage: $0 [stop]" >&2; exit 2; }

mkdir -p "$STATE_DIR"
stop_node
if cast chain-id --rpc-url "$RPC" >/dev/null 2>&1; then
  echo "port $PORT is already serving a chain that this script did not start; set LOCALNET_PORT" >&2; exit 1
fi

# shanghai matches Aevum (no blob fields; TSTORE/MCOPY rejected)
nohup anvil --hardfork shanghai --chain-id "$CHAIN_ID" --port "$PORT" >"$STATE_DIR/anvil.log" 2>&1 &
echo $! >"$PIDFILE"
for _ in $(seq 1 30); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 0.5; done
[[ "$(cast chain-id --rpc-url "$RPC")" == "$CHAIN_ID" ]] || { echo "anvil did not start; see $STATE_DIR/anvil.log" >&2; exit 1; }
echo "localnet up: $RPC (chain $CHAIN_ID, pid $(cat "$PIDFILE"))"
# A failure below leaves the node running for inspection; `bash scripts/localnet.sh stop` cleans up.

OWNER="$(wallet_field owner address)"; DEPLOYER="$(wallet_field deployer address)"
echo "== native gas: 10 ETH each to deployer and owner"
for addr in "$DEPLOYER" "$OWNER"; do
  cast rpc anvil_setBalance "$addr" 0x8ac7230489e80000 --rpc-url "$RPC" >/dev/null
done

echo "== mock stablecoin (6 decimals), 1,000 units to owner"
(cd contracts && forge build >/dev/null)
TOKEN=$(cd contracts && forge create test/mocks/MockTokens.sol:MockERC20 --broadcast --rpc-url "$RPC" \
  --private-key "$(wallet_field deployer privateKey)" --json |
  python3 -I -c 'import json,sys;print(json.load(sys.stdin)["deployedTo"])')
cast send "$TOKEN" 'mint(address,uint256)' "$OWNER" 1000000000 \
  --private-key "$(wallet_field deployer privateKey)" --rpc-url "$RPC" >/dev/null
echo "token $TOKEN; owner balance $(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$OWNER" --rpc-url "$RPC")"

echo "== gas to signing roles (from owner)"
bash scripts/fund-roles.sh 0.05 --rpc-url "$RPC"

echo "== deploy"
CHAIN_ID="$CHAIN_ID" TOKEN_ADDRESS="$TOKEN" \
  bash scripts/deploy-contracts.sh --broadcast --local --rpc-url "$RPC" --label "$LABEL" | tail -8
MANIFEST="contracts/deployments/$LABEL/deployment.json"
addr() { python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["contracts"][sys.argv[2]]["address"])' "$MANIFEST" "$1"; }
ESCROW="$(addr JobEscrow)"; FACTORY="$(addr VaultFactory)"

snapshot() {
  for role in provider evaluator platform; do
    printf '%s=%s ' "$role" "$(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$(wallet_field $role address)" --rpc-url "$RPC" | awk '{print $1}')"
  done
  echo
}
SMOKE=(--rpc-url "$RPC" --label "$LABEL")
echo "== smoke: accept"; bash scripts/smoke-contracts.sh accept "${SMOKE[@]}" | grep -E "status|liabilities"; snapshot
echo "== smoke: reject"; bash scripts/smoke-contracts.sh reject "${SMOKE[@]}" | grep -E "status|liabilities"; snapshot
echo "== smoke: fund-short, wait past deadline, expire"
JOB=$(bash scripts/smoke-contracts.sh fund-short "${SMOKE[@]}" | grep -A1 "funded job" | tail -1 | tr -d ' ')
echo "job $JOB"
cast rpc evm_increaseTime 61 --rpc-url "$RPC" >/dev/null && cast rpc evm_mine --rpc-url "$RPC" >/dev/null
bash scripts/smoke-contracts.sh expire "$JOB" "${SMOKE[@]}" | grep -E "status|liabilities"; snapshot
ESCROW_BAL=$(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$ESCROW" --rpc-url "$RPC" | awk '{print $1}')
[[ "$ESCROW_BAL" == "0" ]] || { echo "escrow still holds $ESCROW_BAL token units" >&2; exit 1; }

cat >"$STATE_DIR/env" <<EOF
# Fedora localnet (written by scripts/localnet.sh; chain $CHAIN_ID; not Aevum)
QDAY_RPC_URL=$RPC
CHAIN_ID=$CHAIN_ID
TOKEN_ADDRESS=$TOKEN
ESCROW_ADDRESS=$ESCROW
VAULT_FACTORY_ADDRESS=$FACTORY
DEPLOY_BLOCK=$(python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["contracts"]["JobEscrow"]["block"])' "$MANIFEST")
EOF
echo "== addresses written to .localnet/env"
cat "$STATE_DIR/env"
echo "LOCALNET READY (stop with: bash scripts/localnet.sh stop)"
