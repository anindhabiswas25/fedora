#!/usr/bin/env bash
# Sends gas (tQDAY) from `owner` to the role wallets that sign transactions.
#   bash scripts/fund-roles.sh [amount-in-tQDAY, default 0.05] [--rpc-url URL]
set -euo pipefail
source "$(dirname "$0")/lib/wallets.sh"
AMOUNT="${1:-0.05}"; RPC="https://rpc-test.qday.info"
[[ "${2:-}" == "--rpc-url" ]] && RPC="$3"
OWNER_PK="$(wallet_field owner privateKey)"
for role in agent provider externalProvider evaluator keeper; do
  addr="$(wallet_field "$role" address)"
  bal="$(cast balance "$addr" --rpc-url "$RPC")"
  if [[ "$(cast to-wei "$AMOUNT")" -le "$bal" ]]; then
    echo "$role $addr already has $(cast from-wei "$bal") tQDAY"
    continue
  fi
  tx=$(cast send "$addr" --value "${AMOUNT}ether" --private-key "$OWNER_PK" --rpc-url "$RPC" --json |
    python3 -I -c 'import json,sys;print(json.load(sys.stdin)["transactionHash"])')
  echo "$role $addr <- $AMOUNT tQDAY  tx $tx"
done
