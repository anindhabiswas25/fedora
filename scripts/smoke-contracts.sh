#!/usr/bin/env bash
# Runs real jobs against a deployed system (T-SC12). Every role signs with its own key from
# .secrets/wallets.json. Addresses come from contracts/deployments/<label>/deployment.json.
#
#   bash scripts/smoke-contracts.sh accept|reject|fund-short [--rpc-url URL] [--label NAME]
#   bash scripts/smoke-contracts.sh expire <jobId>  [--rpc-url URL] [--label NAME]
set -euo pipefail
source "$(dirname "$0")/lib/wallets.sh"
cd "$FEDORA_ROOT"

MODE="${1:?mode: accept | reject | fund-short | expire <jobId>}"; shift
JOB=""
[[ "$MODE" == "expire" ]] && { JOB="${1:?jobId required}"; shift; }
RPC="https://rpc-test.qday.info"; LABEL="44005"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --rpc-url) RPC="$2"; shift ;;
    --label) LABEL="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

MANIFEST="contracts/deployments/$LABEL/deployment.json"
field() { python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["contracts"][sys.argv[2]]["address"])' "$MANIFEST" "$1"; }
export ESCROW_ADDRESS="$(field JobEscrow)" VAULT_FACTORY_ADDRESS="$(field VaultFactory)"
export OWNER_PK="$(wallet_field owner privateKey)" AGENT_PK="$(wallet_field agent privateKey)"
export PROVIDER_PK="$(wallet_field provider privateKey)" EVALUATOR_PK="$(wallet_field evaluator privateKey)"
export KEEPER_PK="$(wallet_field keeper privateKey)"

case "$MODE" in
  accept) SIG=("accept()") ;;
  reject) SIG=("reject()") ;;
  fund-short) SIG=("fundShort()") ;;
  expire) SIG=("expireAndClaim(bytes32)" "$JOB") ;;
  *) echo "unknown mode $MODE" >&2; exit 2 ;;
esac

(cd contracts && forge script script/Smoke.s.sol:Smoke --sig "${SIG[@]}" --rpc-url "$RPC" --broadcast --slow -vv)
