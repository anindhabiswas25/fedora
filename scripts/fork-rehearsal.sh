#!/usr/bin/env bash
# Full Step 2 rehearsal on an Anvil fork of live QDay Aevum: real chain id 44005 and real tUSD8 code,
# with fork-only balances. It runs the exact commands used for the live deployment.
#   bash scripts/fork-rehearsal.sh
set -euo pipefail
source "$(dirname "$0")/lib/wallets.sh"
cd "$FEDORA_ROOT"

PORT="${FORK_PORT:-8546}"; FORK="http://127.0.0.1:$PORT"; LABEL="fork-44005"
TOKEN=0x456569838f1d43009A91ebA4263147Afd7233483
BALANCE_SLOT=11 # tUSD8 _balances mapping slot (found by probing live storage)

# shanghai matches Aevum (no blob fields; TSTORE/MCOPY rejected)
anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --port "$PORT" --silent &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do cast chain-id --rpc-url "$FORK" >/dev/null 2>&1 && break; sleep 1; done
echo "fork up: chain $(cast chain-id --rpc-url "$FORK"), block $(cast block-number --rpc-url "$FORK")"

echo "== fork-only funding: deployer and owner get tQDAY; owner gets 1 tUSD8"
for role in deployer owner; do
  cast rpc anvil_setBalance "$(wallet_field $role address)" 0x8ac7230489e80000 --rpc-url "$FORK" >/dev/null # 10 tQDAY
done
OWNER="$(wallet_field owner address)"
cast rpc anvil_setStorageAt "$TOKEN" "$(cast index address "$OWNER" $BALANCE_SLOT)" \
  "$(cast to-uint256 1000000)" --rpc-url "$FORK" >/dev/null
echo "owner tUSD8: $(cast call $TOKEN 'balanceOf(address)(uint256)' "$OWNER" --rpc-url "$FORK")"

echo "== Step 1 gate on the fork: real tUSD8 transfer owner -> recipient"
QDAY_RPC_URL="$FORK" bash scripts/chain-preflight.sh --transfer | tail -3

echo "== gas to signing roles (from owner)"
bash scripts/fund-roles.sh 0.05 --rpc-url "$FORK"

echo "== deploy"
bash scripts/deploy-contracts.sh --broadcast --rpc-url "$FORK" --label "$LABEL" | tail -8

snapshot() {
  for role in provider evaluator platform; do
    printf '%s=%s ' "$role" "$(cast call $TOKEN 'balanceOf(address)(uint256)' "$(wallet_field $role address)" --rpc-url "$FORK" | awk '{print $1}')"
  done
  echo
}
echo "== smoke: accept"; bash scripts/smoke-contracts.sh accept --rpc-url "$FORK" --label "$LABEL" | grep -E "status|liabilities"; snapshot
echo "== smoke: reject"; bash scripts/smoke-contracts.sh reject --rpc-url "$FORK" --label "$LABEL" | grep -E "status|liabilities"; snapshot
echo "== smoke: fund-short, wait past deadline, expire"
JOB=$(bash scripts/smoke-contracts.sh fund-short --rpc-url "$FORK" --label "$LABEL" | grep -A1 "funded job" | tail -1 | tr -d ' ')
echo "job $JOB"
cast rpc evm_increaseTime 61 --rpc-url "$FORK" >/dev/null && cast rpc evm_mine --rpc-url "$FORK" >/dev/null
bash scripts/smoke-contracts.sh expire "$JOB" --rpc-url "$FORK" --label "$LABEL" | grep -E "status|liabilities"; snapshot
ESCROW=$(python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["contracts"]["JobEscrow"]["address"])' "contracts/deployments/$LABEL/deployment.json")
echo "escrow tUSD8 balance: $(cast call $TOKEN 'balanceOf(address)(uint256)' "$ESCROW" --rpc-url "$FORK")"
echo "REHEARSAL PASSED"
