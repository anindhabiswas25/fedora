#!/usr/bin/env bash
# Deploys settlement mode "dispute-v1" (ADR-006): DisputeEscrow + its own VaultFactory, beside JobEscrow.
# UNAUDITED: testnet only. The existing JobEscrow deployment and its manifest are not touched.
#
#   bash scripts/deploy-dispute.sh                 # simulate only; sends nothing
#   bash scripts/deploy-dispute.sh --broadcast     # deploy to QDay Aevum
#   options: --rpc-url URL (default Aevum)  --label NAME (default 44005)
#            --challenge SECONDS (default 900)  --resolution SECONDS (default 1800)
#
# Keys come from .secrets/wallets.json: `deployer` signs; `platform` is the fee recipient; `arbitrator` is
# the fixed arbitrator (its key never touches this script: only its address).
set -euo pipefail
source "$(dirname "$0")/lib/wallets.sh"
cd "$FEDORA_ROOT"

RPC="https://rpc-test.qday.info"; LABEL="44005"; BROADCAST=0; CHALLENGE=900; RESOLUTION=1800
while [[ $# -gt 0 ]]; do
  case "$1" in
    --broadcast) BROADCAST=1 ;;
    --rpc-url) RPC="$2"; shift ;;
    --label) LABEL="$2"; shift ;;
    --challenge) CHALLENGE="$2"; shift ;;
    --resolution) RESOLUTION="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

export CHAIN_ID="${CHAIN_ID:-44005}"
export TOKEN_ADDRESS="${TOKEN_ADDRESS:-0x456569838f1d43009A91ebA4263147Afd7233483}"
export PLATFORM_FEE_ADDRESS="$(wallet_field platform address)"
export ARBITRATOR_ADDRESS="$(wallet_field arbitrator address)"
export CHALLENGE_WINDOW="$CHALLENGE" RESOLUTION_WINDOW="$RESOLUTION"
DEPLOYER_PK="$(wallet_field deployer privateKey)"
DEPLOYER="$(wallet_field deployer address)"

echo "== build + Aevum opcode check"
(cd contracts && forge build >/dev/null)
python3 -I scripts/check-evm-opcodes.py contracts/out

echo "== forge script DeployDispute ($([[ $BROADCAST == 1 ]] && echo broadcast || echo simulation))"
ARGS=(script script/DeployDispute.s.sol:DeployDispute --rpc-url "$RPC" --private-key "$DEPLOYER_PK")
[[ "$BROADCAST" == "1" ]] && ARGS+=(--broadcast --slow)
(cd contracts && forge "${ARGS[@]}")

if [[ "$BROADCAST" == "1" ]]; then
  echo "== manifest"
  mkdir -p "contracts/deployments/$LABEL"
  python3 -I - "$CHAIN_ID" "$RPC" "$LABEL" "$TOKEN_ADDRESS" "$PLATFORM_FEE_ADDRESS" "$ARBITRATOR_ADDRESS" \
    "$CHALLENGE" "$RESOLUTION" "$DEPLOYER" <<'PY'
import json, subprocess, sys
chain, rpc, label, token, platform, arbitrator, challenge, resolution, deployer = sys.argv[1:]
run = json.load(open(f"contracts/broadcast/DeployDispute.s.sol/{chain}/run-latest.json"))
contracts, calls = {}, []
for tx, rc in zip(run["transactions"], run["receipts"]):
    if tx["transactionType"] == "CREATE":
        addr = tx["contractAddress"].lower()
        code = subprocess.run(["cast", "code", addr, "--rpc-url", rpc], capture_output=True, text=True, check=True).stdout.strip()
        keccak = subprocess.run(["cast", "keccak", code], capture_output=True, text=True, check=True).stdout.strip()
        contracts[tx["contractName"]] = {"address": addr, "tx": tx["hash"], "block": int(rc["blockNumber"], 16),
                                         "gasUsed": int(rc["gasUsed"], 16), "runtimeCodeKeccak": keccak}
    else:
        calls.append({"function": tx.get("function"), "tx": tx["hash"], "block": int(rc["blockNumber"], 16)})
out = {"schemaVersion": "1.0", "settlementMode": "dispute-v1", "audited": False, "scope": "testnet-only",
       "label": label, "chainId": int(chain), "rpc": rpc, "token": token, "platformFeeRecipient": platform,
       "arbitrator": arbitrator, "challengeWindowSeconds": int(challenge), "resolutionWindowSeconds": int(resolution),
       "deployer": deployer, "contracts": contracts, "calls": calls}
open(f"contracts/deployments/{label}/dispute-v1.json", "w").write(json.dumps(out, indent=2) + "\n")
print(json.dumps(out, indent=2))
PY
fi
