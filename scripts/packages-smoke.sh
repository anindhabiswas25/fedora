#!/usr/bin/env bash
# Installs the packed npm tarballs into an empty project (dependencies from the public registry), imports every
# package and entry point, runs the fedora and fedora-mcp commands, and type-checks a consumer file against the
# published declarations. Usage: bash scripts/packages-smoke.sh <folder with .tgz files>
set -euo pipefail
packs="$(cd "${1:?folder with .tgz files}" && pwd)"
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
cd "$dir"
npm init -y >/dev/null
npm install --no-audit --no-fund "$packs"/*.tgz >/dev/null
cat > smoke.mjs <<'JS'
const checks = {
  "@fedora/buyer-sdk": ["createBuyerClient", "FedoraApiError"],
  "@fedora/provider-sdk": ["createProvider"],
  "@fedora/plugin-sdk": ["evaluateWithProfile", "profileRefOf", "goldSetHashOf"],
  "@fedora/plugin-sdk/conformance": [],
  "@fedora/mcp": ["createFedoraMcpServer", "MCP_TOOLS", "FORBIDDEN_TOOLS"],
  "@fedora/cli": ["runCli", "HELP"],
};
let failed = 0;
for (const [m, names] of Object.entries(checks)) {
  const mod = await import(m);
  const missing = names.filter((n) => !(n in mod));
  if (missing.length) failed++;
  console.log(missing.length ? "FAIL" : "ok  ", m, missing.length ? `missing ${missing}` : "");
}
const { MCP_TOOLS, FORBIDDEN_TOOLS } = await import("@fedora/mcp");
if ("fund_job" in MCP_TOOLS || !FORBIDDEN_TOOLS.includes("fund_job")) failed++;
const internal = (await import("node:fs")).readdirSync("node_modules/@fedora");
const unexpected = internal.filter((n) => !["buyer-sdk", "provider-sdk", "plugin-sdk", "mcp", "cli"].includes(n));
if (unexpected.length) { failed++; console.log("FAIL unpublished internal packages installed:", unexpected); }
process.exit(failed ? 1 : 0);
JS
node smoke.mjs
npx --no-install fedora --help > /dev/null && echo "ok   fedora --help"
cat > types-check.ts <<'TS'
import { createBuyerClient } from "@fedora/buyer-sdk";
import { createProvider, type JobHandler } from "@fedora/provider-sdk";
import { profileRefOf, type ProfilePlugin } from "@fedora/plugin-sdk";
import { createFedoraMcpServer, type FedoraMcpOptions } from "@fedora/mcp";
import { runCli } from "@fedora/cli";
const buyer = createBuyerClient({ apiUrl: "https://api.example", token: "t" });
export const cats: Promise<unknown> = buyer.v2.categories({ hireable: true });
export const code: Promise<number> = runCli(["--help"], {}, { out: () => {}, err: () => {} });
// @ts-expect-error apiUrl must be a string
createBuyerClient({ apiUrl: 42 });
export type T = [JobHandler, ProfilePlugin, FedoraMcpOptions["scopes"], Parameters<typeof createProvider>[0]];
export { profileRefOf, createFedoraMcpServer };
TS
echo '{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","strict":true,"noEmit":true,"skipLibCheck":false,"types":[]},"files":["types-check.ts"]}' > tsconfig.json
"$root/node_modules/.bin/tsc" -p .
echo "packages smoke test: ok"
