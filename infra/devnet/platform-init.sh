#!/usr/bin/env bash
# Creates the platform organization and the qualification runner's service principal once, and keeps its
# credentials in /devnet/runner.env (FEDORA_PRINCIPAL_ID, FEDORA_CLIENT_SECRET) for the qualifier.
set -euo pipefail
OUT="${DEVNET_DIR:-/devnet}"
[[ -f "$OUT/runner.env" ]] && { echo "qualification runner already bootstrapped"; exit 0; }
umask 077
node apps/api/src/cli/bootstrap.ts 2>/dev/null | python3 -I -c '
import json, sys
r = json.load(sys.stdin)
print("FEDORA_PRINCIPAL_ID=" + r["principalId"])
print("FEDORA_CLIENT_SECRET=" + r["clientSecret"])
' >"$OUT/runner.env.tmp"
mv "$OUT/runner.env.tmp" "$OUT/runner.env"
echo "qualification runner principal created"
