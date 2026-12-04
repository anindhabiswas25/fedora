#!/usr/bin/env bash
# Deploys JobEscrow + VaultFactory and writes a signed deployment manifest (PRD §11, T-SC12).
#
#   bash scripts/deploy-contracts.sh                       # simulate only; sends nothing
#   bash scripts/deploy-contracts.sh --broadcast           # deploy to QDay Aevum
#   bash scripts/deploy-contracts.sh --broadcast --verify  # also verify source on Blockscout
#   options: --rpc-url URL (default Aevum)  --label NAME (default 44005)
#            --local  skip the Aevum-only chain preflight and record no explorer (scripts/localnet.sh)
#
# Keys come from .secrets/wallets.json: `deployer` signs; `platform` is the fee recipient.
set -euo pipefail
source "$(dirname "$0")/lib/wallets.sh"
cd "$FEDORA_ROOT"

RPC="https://rpc-test.qday.info"; LABEL="44005"; BROADCAST=0; VERIFY=0; LOCAL=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --broadcast) BROADCAST=1 ;;
    --verify) VERIFY=1 ;;
    --local) LOCAL=1 ;;
    --rpc-url) RPC="$2"; shift ;;
    --label) LABEL="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

export CHAIN_ID="${CHAIN_ID:-44005}"
export TOKEN_ADDRESS="${TOKEN_ADDRESS:-0x456569838f1d43009A91ebA4263147Afd7233483}"
export PLATFORM_FEE_ADDRESS="$(wallet_field platform address)"
DEPLOYER_PK="$(wallet_field deployer privateKey)"
DEPLOYER="$(wallet_field deployer address)"

if [[ "$LOCAL" == "1" ]]; then
  [[ "$VERIFY" == "0" ]] || { echo "--verify needs a real explorer; not with --local" >&2; exit 2; }
  echo "== preflight skipped (--local, chain $CHAIN_ID)"
else
  echo "== preflight ($RPC)"
  QDAY_RPC_URL="$RPC" TOKEN_ADDRESS="$TOKEN_ADDRESS" bash scripts/chain-preflight.sh
fi

echo "== build + Aevum opcode check"
(cd contracts && forge build >/dev/null)
python3 -I scripts/check-evm-opcodes.py contracts/out

if [[ "$BROADCAST" == "1" ]]; then
  gas=$(cast balance "$DEPLOYER" --rpc-url "$RPC")
  [[ "$gas" != "0" ]] || { echo "deployer $DEPLOYER has no tQDAY; fund it at https://faucet.qday.info/" >&2; exit 1; }
  echo "deployer $DEPLOYER balance: $(cast from-wei "$gas") tQDAY"
fi

echo "== forge script Deploy ($([[ $BROADCAST == 1 ]] && echo broadcast || echo simulation))"
ARGS=(script script/Deploy.s.sol:Deploy --rpc-url "$RPC" --private-key "$DEPLOYER_PK")
[[ "$BROADCAST" == "1" ]] && ARGS+=(--broadcast --slow)
(cd contracts && forge "${ARGS[@]}")

if [[ "$BROADCAST" == "1" ]]; then
  echo "== manifest"
  python3 -I scripts/write-deployment-manifest.py --label "$LABEL" --rpc "$RPC" --chain-id "$CHAIN_ID" \
    --token "$TOKEN_ADDRESS" --platform "$PLATFORM_FEE_ADDRESS" --deployer "$DEPLOYER" \
    --explorer "$([[ $LOCAL == 1 ]] && echo none || echo https://explorer-test.qday.info)"
  MANIFEST="contracts/deployments/$LABEL/deployment.json"
  DIGEST=$(cast keccak "$(cat "$MANIFEST")")
  SIG=$(cast wallet sign --private-key "$DEPLOYER_PK" "$DIGEST")
  cast wallet verify --address "$DEPLOYER" "$DIGEST" "$SIG" >/dev/null
  printf '{\n  "signer": "%s",\n  "scheme": "EIP-191 personal_sign over keccak256(deployment.json bytes)",\n  "message": "%s",\n  "signature": "%s"\n}\n' \
    "$DEPLOYER" "$DIGEST" "$SIG" > "contracts/deployments/$LABEL/deployment.sig.json"
  echo "signed manifest: $MANIFEST (+ deployment.sig.json)"

  if [[ "$VERIFY" == "1" ]]; then
    ESCROW=$(python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["contracts"]["JobEscrow"]["address"])' "$MANIFEST")
    FACTORY=$(python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["contracts"]["VaultFactory"]["address"])' "$MANIFEST")
    (cd contracts &&
      forge verify-contract "$ESCROW" src/JobEscrow.sol:JobEscrow --chain-id "$CHAIN_ID" \
        --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ \
        --constructor-args "$(cast abi-encode 'constructor(address,address)' "$TOKEN_ADDRESS" "$PLATFORM_FEE_ADDRESS")" &&
      forge verify-contract "$FACTORY" src/VaultFactory.sol:VaultFactory --chain-id "$CHAIN_ID" \
        --verifier blockscout --verifier-url https://explorer-test.qday.info/api/ \
        --constructor-args "$(cast abi-encode 'constructor(address,address)' "$TOKEN_ADDRESS" "$ESCROW")")
  fi
fi
