# shellcheck shell=bash
# Reads role wallets from .secrets/wallets.json (gitignored, testnet only). Source this file.
#   wallet_field <role> <address|privateKey>
FEDORA_ROOT="${FEDORA_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
WALLETS_FILE="${WALLETS_FILE:-$FEDORA_ROOT/.secrets/wallets.json}"

wallet_field() {
  [[ -f "$WALLETS_FILE" ]] || { echo "missing $WALLETS_FILE" >&2; return 1; }
  python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["wallets"][sys.argv[2]][sys.argv[3]])' \
    "$WALLETS_FILE" "$1" "$2"
}
