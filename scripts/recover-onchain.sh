#!/usr/bin/env bash
# T-OP04: settle a job's money with the Fedora backend completely offline.
#
# Needs only Foundry's `cast`, an RPC endpoint and any funded key (for gas). Nothing here talks to the Fedora
# API, database, queue or keeper: every value is read from JobEscrow itself, and every call is
# permissionless. `expire` refunds the vault in full once the applicable deadline has passed; `claim` pays
# a credited beneficiary (the transfer always goes to that beneficiary, whoever sends the call).
#
#   RPC_URL=...  ESCROW_ADDRESS=0x...  PRIVATE_KEY=0x...  scripts/recover-onchain.sh <jobId> [status|expire|claim|all]
#
#   status  print the job as JobEscrow records it, with each beneficiary's claimable amount (read-only)
#   expire  expire the job if its deadline has passed (simulated first; refused otherwise)
#   claim   pay every beneficiary with a non-zero claimable amount
#   all     expire if possible, then claim (default)
#
# Exit codes: 0 done, 1 error, 2 nothing to do yet (deadline not reached, or nothing claimable).
set -euo pipefail

usage() { sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
[[ $# -ge 1 ]] || usage
JOB="$1"
ACTION="${2:-all}"
[[ "$JOB" =~ ^0x[0-9a-fA-F]{64}$ ]] || { echo "error: jobId must be a 0x-prefixed bytes32" >&2; exit 1; }
: "${RPC_URL:?set RPC_URL}"
: "${ESCROW_ADDRESS:?set ESCROW_ADDRESS}"
command -v cast >/dev/null || { echo "error: Foundry's cast is required (https://getfoundry.sh)" >&2; exit 1; }

STATUS_NAMES=(NONE FUNDED SUBMITTED COMPLETED REJECTED EXPIRED)
JOB_SIG='getJob(bytes32)((address,uint64,address,uint64,address,uint8,uint256,uint256,uint256,bytes32,bytes32,bytes32,bytes32,bytes32))'

read_job() {
  local raw
  raw="$(cast call --rpc-url "$RPC_URL" "$ESCROW_ADDRESS" "$JOB_SIG" "$JOB")"
  # (vault, deliveryDeadline, provider, reviewDeadline, evaluator, status, workerFee, evaluatorFee, platformFee, ...)
  raw="${raw#(}"; raw="${raw%)}"
  IFS=',' read -r -a F <<<"${raw// /}"
  VAULT="${F[0]}"; DELIVERY="${F[1]%%[*}"; PROVIDER="${F[2]}"; REVIEW="${F[3]%%[*}"
  EVALUATOR="${F[4]}"; STATUS="${F[5]}"
  PLATFORM="$(cast call --rpc-url "$RPC_URL" "$ESCROW_ADDRESS" 'platform()(address)')"
  NOW="$(cast block --rpc-url "$RPC_URL" latest --field timestamp)"
}

claimable() {
  local v
  v="$(cast call --rpc-url "$RPC_URL" "$ESCROW_ADDRESS" 'claimable(bytes32,address)(uint256)' "$JOB" "$1")"
  echo "${v%% *}"
}

status() {
  read_job
  echo "job       $JOB"
  echo "status    ${STATUS_NAMES[$STATUS]:-UNKNOWN($STATUS)}"
  echo "chain now $NOW   delivery deadline $DELIVERY   review deadline $REVIEW"
  for who in "vault:$VAULT" "provider:$PROVIDER" "evaluator:$EVALUATOR" "platform:$PLATFORM"; do
    echo "claimable ${who%%:*} ${who#*:} $(claimable "${who#*:}")"
  done
}

send() {
  : "${PRIVATE_KEY:?set PRIVATE_KEY (any funded key; it only pays gas)}"
  # Simulate first: a call the chain would refuse is reported, never sent.
  if ! cast call --rpc-url "$RPC_URL" --from "$(cast wallet address --private-key "$PRIVATE_KEY")" \
      "$ESCROW_ADDRESS" "$@" >/dev/null 2>&1; then
    return 3
  fi
  cast send --rpc-url "$RPC_URL" --private-key "$PRIVATE_KEY" "$ESCROW_ADDRESS" "$@" --json \
    | sed -n 's/.*"transactionHash":"\(0x[0-9a-f]*\)".*/\1/p'
}

expire() {
  read_job
  local s="${STATUS_NAMES[$STATUS]}"
  if [[ "$s" != FUNDED && "$s" != SUBMITTED ]]; then
    echo "expire: job is $s; nothing to expire"; return 2
  fi
  local due="$DELIVERY"; [[ "$s" == SUBMITTED ]] && due="$REVIEW"
  if (( NOW < due )); then
    echo "expire: not yet; the $( [[ $s == FUNDED ]] && echo delivery || echo review ) deadline is in $((due - NOW))s"
    return 2
  fi
  local tx
  if tx="$(send 'expire(bytes32)' "$JOB")"; then
    echo "expired   tx $tx (full refund credited to vault $VAULT)"
  else
    echo "expire: the chain refused the call (simulation reverted)" >&2; return 1
  fi
}

claim() {
  read_job
  local paid=0
  for addr in "$VAULT" "$PROVIDER" "$EVALUATOR" "$PLATFORM"; do
    local amt; amt="$(claimable "$addr")"
    [[ "$amt" == 0 ]] && continue
    local tx
    if tx="$(send 'claim(bytes32,address)' "$JOB" "$addr")"; then
      echo "claimed   $amt base units to $addr  tx $tx"; paid=$((paid + 1))
    else
      echo "claim: the chain refused paying $addr (simulation reverted)" >&2; return 1
    fi
  done
  (( paid > 0 )) || { echo "claim: nothing claimable"; return 2; }
}

case "$ACTION" in
  status) status ;;
  expire) expire ;;
  claim) claim ;;
  all)
    rc=0; expire || rc=$?
    (( rc == 1 )) && exit 1
    claim || { rc2=$?; (( rc2 == 1 )) && exit 1; (( rc == 2 )) && exit 2; }
    ;;
  *) usage ;;
esac
