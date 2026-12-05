#!/usr/bin/env bash
# Starts one Fedora process in the devnet with only what it needs:
#   run.sh [role:ENV_NAME ...] [file:/path/to/env] -- command args...
# role:ENV_NAME exports /devnet/keys/<role> as ENV_NAME (one key per process); file: sources an env file.
# Every process also gets the public chain configuration from /devnet/chain.env.
set -euo pipefail
OUT="${DEVNET_DIR:-/devnet}"
for _ in $(seq 1 300); do [[ -f "$OUT/chain.env" ]] && break; sleep 1; done
set -a
# shellcheck disable=SC1091
source "$OUT/chain.env"
while [[ $# -gt 0 && "$1" != "--" ]]; do
  case "$1" in
    file:*) # shellcheck disable=SC1090
      source "${1#file:}" ;;
    *:*) export "${1#*:}=$(cat "$OUT/keys/${1%%:*}")" ;;
    *) echo "run.sh: bad argument $1" >&2; exit 64 ;;
  esac
  shift
done
set +a
[[ "${1:-}" == "--" ]] && shift
exec "$@"
