#!/usr/bin/env bash
# Fedora chain preflight (PRD §11). Read-only by default; aborts on any unexpected chain, token or code.
#
#   bash scripts/chain-preflight.sh                  # read-only checks
#   bash scripts/chain-preflight.sh --transfer       # also sends 0.01 tUSD8 (needs keystore account)
#
# Transfer mode signs with one of:
#   - .secrets/wallets.json (default; gitignored testnet wallets): sends owner -> recipient.
#     Override the file with PREFLIGHT_WALLETS_FILE.
#   - a Foundry keystore: PREFLIGHT_ACCOUNT=<name> and PREFLIGHT_RECIPIENT=<address>
set -euo pipefail

RPC="${QDAY_RPC_URL:-https://rpc-test.qday.info}"
EXPECTED_CHAIN_ID=44005
TOKEN="${TOKEN_ADDRESS:-0x456569838f1d43009A91ebA4263147Afd7233483}"
EXPECTED_DECIMALS=6
EXPECTED_SYMBOL='"tUSD8"'
TRANSFER_BASE_UNITS=10000 # 0.01 tUSD8

fail() { echo "PREFLIGHT FAILED: $*" >&2; exit 1; }
ok() { echo "  ok  $*"; }
command -v cast >/dev/null || fail "Foundry 'cast' not installed"

echo "Fedora chain preflight -> $RPC"

chain_id=$(cast chain-id --rpc-url "$RPC") || fail "RPC unreachable"
[[ "$chain_id" == "$EXPECTED_CHAIN_ID" ]] || fail "chain id $chain_id != $EXPECTED_CHAIN_ID"
ok "chain id $chain_id"

code=$(cast code "$TOKEN" --rpc-url "$RPC")
[[ "$code" != "0x" && -n "$code" ]] || fail "no contract code at token $TOKEN"
ok "token code present (${#code} hex chars)"
# Proxy detection: EIP-1967 and the legacy ZeppelinOS slot. A proxy's admin can change token behavior,
# so escrow must verify balance deltas (PRD SC-01/SC-02) and token upgrades are an ADR-005 watch item.
impl_1967=$(cast storage "$TOKEN" 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc --rpc-url "$RPC")
impl_zos=$(cast storage "$TOKEN" 0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3 --rpc-url "$RPC")
if [[ ! "$impl_1967" =~ ^0x0+$ ]]; then
  echo "  WARN token is an EIP-1967 proxy; implementation 0x${impl_1967:26}"
elif [[ ! "$impl_zos" =~ ^0x0+$ ]]; then
  echo "  WARN token is a ZeppelinOS AdminUpgradeabilityProxy; implementation 0x${impl_zos:26}"
else
  ok "token is not a known proxy"
fi

decimals=$(cast call "$TOKEN" 'decimals()(uint8)' --rpc-url "$RPC")
[[ "$decimals" == "$EXPECTED_DECIMALS" ]] || fail "decimals $decimals != $EXPECTED_DECIMALS"
ok "decimals $decimals"

symbol=$(cast call "$TOKEN" 'symbol()(string)' --rpc-url "$RPC")
[[ "$symbol" == "$EXPECTED_SYMBOL" ]] || fail "symbol $symbol != $EXPECTED_SYMBOL"
ok "symbol $symbol"

head=$(cast block-number --rpc-url "$RPC")
t_now=$(cast block "$head" --field timestamp --rpc-url "$RPC")
t_old=$(cast block $((head - 100)) --field timestamp --rpc-url "$RPC")
ok "head block $head, avg block time over 100 blocks: $(( (t_now - t_old) )) s / 100"
finalized=$(cast block finalized --field number --rpc-url "$RPC" 2>/dev/null || echo "n/a")
ok "finalized block $finalized (lag $(( head - ${finalized/n\/a/$head} )) blocks)"

if cast logs --from-block $((head - 1000)) --to-block "$head" --address "$TOKEN" --rpc-url "$RPC" >/dev/null 2>&1; then
  ok "eth_getLogs over 1000 blocks"
else
  fail "eth_getLogs over 1000 blocks failed"
fi
if cast logs --from-block $((head - 1001)) --to-block "$head" --address "$TOKEN" --rpc-url "$RPC" >/dev/null 2>&1; then
  echo "  NOTE eth_getLogs accepts more than 1000 blocks now; update AEVUM_OBSERVED.maxLogBlockRange"
else
  ok "eth_getLogs range cap is 1000 blocks (indexer pages accordingly)"
fi

TRANSFER=0
for arg in "$@"; do [[ "$arg" == "--transfer" ]] && TRANSFER=1; done
if [[ "$TRANSFER" == "1" ]]; then
  WALLETS_FILE="${PREFLIGHT_WALLETS_FILE:-$(dirname "$0")/../.secrets/wallets.json}"
  if [[ -n "${PREFLIGHT_ACCOUNT:-}" ]]; then
    : "${PREFLIGHT_RECIPIENT:?set PREFLIGHT_RECIPIENT to the recipient address}"
    SIGNER=(--account "$PREFLIGHT_ACCOUNT")
    sender=$(cast wallet address --account "$PREFLIGHT_ACCOUNT")
  elif [[ -f "$WALLETS_FILE" ]]; then
    wallet_field() { python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["wallets"][sys.argv[2]][sys.argv[3]])' "$WALLETS_FILE" "$1" "$2"; }
    SIGNER=(--private-key "$(wallet_field owner privateKey)")
    sender=$(wallet_field owner address)
    PREFLIGHT_RECIPIENT="${PREFLIGHT_RECIPIENT:-$(wallet_field recipient address)}"
  else
    fail "no signer: create .secrets/wallets.json or set PREFLIGHT_ACCOUNT"
  fi
  gas_bal=$(cast balance "$sender" --rpc-url "$RPC")
  [[ "$gas_bal" != "0" ]] || fail "sender $sender has no tQDAY for gas; use https://faucet.qday.info/"
  bal_before=$(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$sender" --rpc-url "$RPC" | awk '{print $1}')
  (( bal_before >= TRANSFER_BASE_UNITS )) || fail "sender $sender has $bal_before base units of tUSD8; need $TRANSFER_BASE_UNITS"
  rcpt_before=$(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$PREFLIGHT_RECIPIENT" --rpc-url "$RPC" | awk '{print $1}')
  echo "  sending $TRANSFER_BASE_UNITS base units tUSD8 $sender -> $PREFLIGHT_RECIPIENT"
  tx=$(cast send "$TOKEN" 'transfer(address,uint256)' "$PREFLIGHT_RECIPIENT" "$TRANSFER_BASE_UNITS" \
        "${SIGNER[@]}" --rpc-url "$RPC" --json | python3 -c 'import sys,json;r=json.load(sys.stdin);print(r["transactionHash"], r["status"], r["blockNumber"], r["gasUsed"])')
  read -r hash status block gas <<<"$tx"
  [[ "$status" == "0x1" || "$status" == "1" ]] || fail "transfer reverted: $hash"
  rcpt_after=$(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$PREFLIGHT_RECIPIENT" --rpc-url "$RPC" | awk '{print $1}')
  (( rcpt_after - rcpt_before == TRANSFER_BASE_UNITS )) || fail "recipient delta $((rcpt_after - rcpt_before)) != $TRANSFER_BASE_UNITS (fee-on-transfer?)"
  ok "transfer $hash in block $((block)), gas used $((gas)), exact balance delta confirmed"
  echo "  explorer: https://explorer-test.qday.info/tx/$hash"
fi

echo "PREFLIGHT PASSED"
