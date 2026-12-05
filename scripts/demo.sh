#!/usr/bin/env bash
# Fedora end-to-end demo (PRD §30), entirely through the `fedora` CLI, on the compose devnet:
#   docker compose up -d --wait && docker compose run --rm --use-aliases demo
#
#   1 a provider registers (wallet sign-in, endpoint proof, signed manifest) and starts its worker
#   2 the platform qualifies it on its OWN worker (unfunded gold-case trials): a passport with raw counts
#   3 a customer owner creates an organization, approves a staging target and signs a capped mandate
#   4 the buyer hires through the CLI: quote, fund in tUSD8 (mock) through a scoped signer
#   5 the provider reports real fixture defects, the evaluator replays: ACCEPT + DEFECT_FOUND, claims paid
#   6 unauthorized attempts are rejected with a reason (agent budget, a direct vault withdrawal)
#   7 a job nobody delivers is refunded in full by a permissionless timeout
#
# On the devnet (compose.yaml): chain 31337, a mock stablecoin and Anvil's public development keys; step 7
# fast-forwards chain time (evm_increaseTime) unless DEMO_REAL_TIME=1. On QDay Aevum (compose.aevum.yaml):
# real tUSD8 testnet funds, real chain time, and the fixture and provider origin published through
# Cloudflare quick tunnels (FIXTURE_TUNNEL, PROVIDER_TUNNEL: their metrics endpoints).
# Settings: DEMO_SLUG, DEMO_PRICE_BASE_UNITS (worker fee), DEMO_TOTAL and DEMO_PER_JOB (mandate caps, tUSD8).
set -euo pipefail
cd /app
DEVNET="${DEVNET_DIR:-/devnet}"
set -a
# shellcheck disable=SC1091
source "$DEVNET/chain.env"
set +a
# A quick tunnel's public URL, from its metrics endpoint.
tunnel_url() {
  local u=""
  for _ in $(seq 1 60); do
    u="$(curl -fsS "$1/quicktunnel" 2>/dev/null | python3 -I -c 'import json,sys;h=json.load(sys.stdin).get("hostname");print("https://"+h if h else "")' || true)"
    [[ -n "$u" ]] && break
    sleep 2
  done
  [[ -n "$u" ]] || { echo "no URL from the tunnel at $1" >&2; exit 1; }
  # A new quick-tunnel name takes a moment to be published. Wait until public DNS has it before anything
  # here looks it up: a local resolver would cache the "not found" answer for many minutes.
  for _ in $(seq 1 90); do
    node -e 'const r=new (require("dns").promises.Resolver)();r.setServers(["1.1.1.1","8.8.8.8"]);
      r.resolve4(process.argv[1]).then(()=>process.exit(0),()=>process.exit(1))' "${u#https://}" && break
    sleep 2
  done
  sleep 5
  echo "$u"
}
[[ -n "${FIXTURE_TUNNEL:-}" ]] && FIXTURE_URL="$(tunnel_url "$FIXTURE_TUNNEL")"
[[ -n "${PROVIDER_TUNNEL:-}" ]] && PROVIDER_ORIGIN="$(tunnel_url "$PROVIDER_TUNNEL")"
: "${FEDORA_API_URL:?}" "${FIXTURE_URL:?}" "${PROVIDER_ORIGIN:?}" "${SERVE_PORT:=7070}"
export FEDORA_API_URL
SLUG="${DEMO_SLUG:-reference-api}"
PRICE="${DEMO_PRICE_BASE_UNITS:-1600000}"
TOTAL="${DEMO_TOTAL:-20}"
PER_JOB="${DEMO_PER_JOB:-2}"
PER_JOB_BASE="$(python3 -I -c 'import sys;from decimal import Decimal;print(int(Decimal(sys.argv[1])*10**6))' "$PER_JOB")"
LOCAL_CHAIN=0
[[ "$CHAIN_ID" == "31337" ]] && LOCAL_CHAIN=1
# Wait for real deadlines anywhere but the local chain.
[[ "$LOCAL_CHAIN" == "1" ]] || DEMO_REAL_TIME=1
link() { [[ -n "${EXPLORER_URL:-}" ]] && note "  $EXPLORER_URL/$1"; return 0; }
key() { cat "$DEVNET/keys/$1"; }
addr() { cast wallet address --private-key "$(key "$1")"; }
WORK="$(mktemp -d)"
PIDS=()
cleanup() {
  local code=$?
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
  if [[ "$code" != "0" ]]; then
    for f in worker signer; do
      [[ -f "$WORK/$f.log" ]] && { echo "--- last lines of the $f log" >&2; tail -20 "$WORK/$f.log" >&2; }
    done
  fi
}
trap cleanup EXIT

bold=$'\e[1m'; dim=$'\e[2m'; off=$'\e[0m'
step() { printf '\n%s== %s%s\n' "$bold" "$*" "$off"; }
note() { printf '%s%s%s\n' "$dim" "$*" "$off"; }
# Prints the command (never the environment, which holds keys) and runs it.
fedora() {
  printf '%s$ fedora %s%s\n' "$dim" "$*" "$off" >&2
  node apps/cli/bin/fedora.ts "$@"
}
# Runs a command that must fail with a given exit code.
expect_code() {
  local want="$1"; shift
  set +e; "$@"; local got=$?; set -e
  [[ "$got" == "$want" ]] || { echo "expected exit $want, got $got" >&2; exit 1; }
}
until_ok() { # until_ok <seconds> <what> <command...>
  local end=$((SECONDS + $1)) what="$2"; shift 2
  until "$@" >/dev/null 2>&1; do
    ((SECONDS < end)) || { echo "timed out waiting for $what" >&2; exit 1; }
    sleep 2
  done
}

PROVIDER_KEY="$(key provider)"
CUSTOMER_KEY="$(key customer)"
AGENT_ADDRESS="$(addr agent)"

# ------------------------------------------------------------------------------------------------ 1
step "1. A provider registers its service"
note "Provider wallet $(addr provider). A separate organization running the open-source reference worker;"
note "Fedora treats it as third-party: no first-party flag, no shortcut in qualification."
label() { printf 'sha256:%s' "$(printf '%s' "$1" | sha256sum | cut -d' ' -f1)"; }
cat >"$WORK/manifest.json" <<JSON
{
  "version": "1.0.0",
  "capability": "api_validation",
  "endpoint": "$PROVIDER_ORIGIN/jobs",
  "inputSchemaRef": "$(label api-replay-v1-input)",
  "outputSchemaRef": "$(label api-replay-v1-output)",
  "evaluationProfile": "api-replay-v1",
  "runtimeTier": "managed",
  "priceBaseUnits": "$PRICE",
  "maxRuntimeSeconds": 120,
  "maxConcurrency": 10,
  "dataClassMax": "public",
  "retentionDays": 7,
  "trainingOnCustomerData": false,
  "modelConfigDeclared": null
}
JSON
note "Provider origin $PROVIDER_ORIGIN (its endpoint proof is served from this run)."
FEDORA_WALLET_KEY="$PROVIDER_KEY" fedora register --manifest "$WORK/manifest.json" --slug "$SLUG" \
  --name "Reference API worker" --serve "$SERVE_PORT" --state "$WORK/provider.json"
SV="$(python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["serviceVersionId"])' "$WORK/provider.json")"

note "The worker gets its own credentials (job and quote scopes only) and starts polling."
FEDORA_WALLET_KEY="$PROVIDER_KEY" fedora principal --name "reference worker" \
  --scopes provider:jobs,provider:quotes:sign,jobs:read --out "$WORK/worker.env"
(
  set -a
  # shellcheck disable=SC1091
  source "$WORK/worker.env"
  set +a
  PROVIDER_PRIVATE_KEY="$PROVIDER_KEY" PROVIDER_STATE="$WORK/provider.json" ALLOW_PRIVATE_TARGETS=1 \
    exec node providers/reference-api/src/cli.ts
) >"$WORK/worker.log" 2>&1 &
WORKER_PID=$!
PIDS+=("$WORKER_PID")

# ------------------------------------------------------------------------------------------------ 2
step "2. The platform qualifies the provider's own worker"
note "Each gold case is an unfunded trial the worker leases and runs; the evaluator replays every delivery."
FEDORA_WALLET_KEY="$PROVIDER_KEY" fedora qualify --version "$SV" --wait --publish

# ------------------------------------------------------------------------------------------------ 3
step "3. A customer owner sets the limits"
CUSTOMER_BALANCE="$(cast call "$TOKEN_ADDRESS" 'balanceOf(address)(uint256)' "$(addr customer)" --rpc-url "$QDAY_RPC_URL" | cut -d' ' -f1)"
note "Customer wallet $(addr customer) holds $(python3 -I -c 'import sys;print(int(sys.argv[1])/10**6)' "$CUSTOMER_BALANCE") tUSD8$([[ $LOCAL_CHAIN == 1 ]] && echo ' (mock)'). Staging target: $FIXTURE_URL"
FEDORA_WALLET_KEY="$CUSTOMER_KEY" fedora org --name "Acme QA"
FEDORA_WALLET_KEY="$CUSTOMER_KEY" fedora target --name "staging api" --url "$FIXTURE_URL" --suite api-suite-v1
FEDORA_WALLET_KEY="$CUSTOMER_KEY" fedora mandate --agent "$AGENT_ADDRESS" --service "$SV" \
  --total "$TOTAL" --per-job "$PER_JOB" | tee "$WORK/mandate.txt"
MANDATE_ID="$(sed -n 's/^ *FEDORA_MANDATE_ID=//p' "$WORK/mandate.txt")"
VAULT="$(sed -n 's/^ *VAULT_ADDRESS=//p' "$WORK/mandate.txt")"

note "The buyer agent gets buyer scopes only; its key lives in a scoped signer that can only fund"
note "checked jobs on this mandate, at most $PER_JOB tUSD8 each."
FEDORA_WALLET_KEY="$CUSTOMER_KEY" fedora principal --name "buyer agent" \
  --scopes quotes:create,quotes:read,jobs:prepare,jobs:fund,jobs:read --out "$WORK/agent.env"
SIGNER_TOKEN="$(python3 -I -c 'import secrets;print(secrets.token_hex(24))')"
SIGNER_PRIVATE_KEY="$(key agent)" VAULT_ADDRESS="$VAULT" MANDATE_IDS="$MANDATE_ID" \
  SIGNER_TOKEN="$SIGNER_TOKEN" SIGNER_HOST=127.0.0.1 SIGNER_PORT=7071 SIGNER_MAX_TOTAL_BASE_UNITS="$PER_JOB_BASE" \
  node apps/signer/src/cli/run.ts >"$WORK/signer.log" 2>&1 &
PIDS+=($!)
until_ok 30 "the scoped signer" node -e "fetch('http://127.0.0.1:7071/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

set -a
# shellcheck disable=SC1091
source "$WORK/agent.env"
set +a
export FEDORA_SIGNER_URL=http://127.0.0.1:7071 FEDORA_SIGNER_TOKEN="$SIGNER_TOKEN" \
  FEDORA_MANDATE_ID="$MANDATE_ID" VAULT_ADDRESS="$VAULT" FEDORA_MAX_PER_JOB="$PER_JOB"

# ------------------------------------------------------------------------------------------------ 4/5
step "4. Hire through the CLI: quote, then fund"
fedora quote --target "staging api" --max "$PER_JOB" | tee "$WORK/quote.txt"
QUOTE="$(grep -oE 'quote_[0-9A-Z]{26}' "$WORK/quote.txt" | head -1)"
fedora fund --quote "$QUOTE" | tee "$WORK/fund.txt"
JOB="$(grep -oE '0x[0-9a-f]{64}' "$WORK/fund.txt" | head -1)"

step "5. The provider reports real defects; the evaluator replays; everyone is paid"
note "Waiting for delivery, independent replay, settlement and claims (confirmed chain events)..."
receipt_final() {
  node apps/cli/bin/fedora.ts receipt --job "$JOB" --json | python3 -I -c '
import json, sys
r = json.load(sys.stdin)
sys.exit(0 if r.get("final") and r.get("claims") and all(c.get("paid") for c in r["claims"]) else 1)'
}
until_ok 900 "settlement" receipt_final
fedora receipt --job "$JOB"

# ------------------------------------------------------------------------------------------------ 6
step "6. Unauthorized attempts are rejected, with a reason"
note "The agent asks for more than its mandate allows:"
expect_code 3 fedora agent "validate the staging api, budget \$50"
note "The agent key tries to take money out of the customer's vault directly (only the owner can):"
printf '%s$ cast send %s "withdrawAvailable(uint256)" 1000000  (from the agent key)%s\n' "$dim" "$VAULT" "$off"
set +e
OUT="$(cast send "$VAULT" 'withdrawAvailable(uint256)' 1000000 --private-key "$(key agent)" \
  --rpc-url "$QDAY_RPC_URL" 2>&1)"
CODE=$?
set -e
[[ "$CODE" != "0" ]] || { echo "the vault paid the agent: this must never happen" >&2; exit 1; }
if grep -q "$(cast sig 'NotOwner()')" <<<"$OUT"; then
  echo "reverted by the vault: NotOwner() (only the owner's wallet can withdraw; the agent can only fund checked jobs)"
else
  echo "$OUT" | grep -oiE 'execution reverted[^"]*' | head -1 || echo "reverted"
fi

# ------------------------------------------------------------------------------------------------ 7
step "7. Nobody delivers: a permissionless timeout refunds the customer"
note "The provider signs a quote, then its worker goes away; the job is funded and nobody delivers."
fedora quote --target "staging api" --max "$PER_JOB" | tee "$WORK/quote2.txt"
QUOTE2="$(grep -oE 'quote_[0-9A-Z]{26}' "$WORK/quote2.txt" | head -1)"
kill "$WORKER_PID" 2>/dev/null || true
wait "$WORKER_PID" 2>/dev/null || true
fedora fund --quote "$QUOTE2" | tee "$WORK/fund2.txt"
JOB2="$(grep -oE '0x[0-9a-f]{64}' "$WORK/fund2.txt" | head -1)"
export FEDORA_WALLET_KEY="$CUSTOMER_KEY" # anyone may call expire; the customer pays the gas here
expect_code 2 fedora expire --job "$JOB2"
if [[ "${DEMO_REAL_TIME:-0}" == "1" ]]; then
  note "Waiting for the delivery deadline in chain time..."
  until_ok 900 "the delivery deadline" bash -c "node apps/cli/bin/fedora.ts expire --job $JOB2 --claim"
else
  note "Devnet: fast-forwarding chain time past the delivery deadline (evm_increaseTime)."
  cast rpc evm_increaseTime 600 --rpc-url "$QDAY_RPC_URL" >/dev/null
  cast rpc evm_mine --rpc-url "$QDAY_RPC_URL" >/dev/null
  # The platform's keeper may expire it first: either way the refund goes to the vault.
  fedora expire --job "$JOB2" --claim || note "(already expired by the keeper)"
fi
refund_shown() { node apps/cli/bin/fedora.ts receipt --job "$JOB2" | grep -qE 'refund .* paid'; }
until_ok 300 "the refund in the receipt" refund_shown
fedora receipt --job "$JOB2"

step "Done"
note "Provider passport, two receipts and every transaction above came from the running platform on chain $CHAIN_ID."
link "address/$ESCROW_ADDRESS"
link "address/$VAULT"
