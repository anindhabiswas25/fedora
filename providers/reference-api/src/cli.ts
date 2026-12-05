import { readFileSync } from "node:fs";
import { createProvider } from "@fedora/provider-sdk";
import { referenceHandler } from "./worker.ts";

/**
 * Runs the reference worker as a polling provider: it signs quotes for its own terms and runs funded jobs.
 *
 * Env:
 *   FEDORA_API_URL
 *   FEDORA_PRINCIPAL_ID, FEDORA_CLIENT_SECRET (from `fedora principal --scopes
 *     provider:jobs,provider:quotes:sign,jobs:read --out <file>`; PROVIDER_PRINCIPAL_ID and
 *     PROVIDER_CLIENT_SECRET are accepted too)
 *   PROVIDER_PRIVATE_KEY   the payout and signing key named in the manifest
 *   QDAY_RPC_URL, CHAIN_ID, ESCROW_ADDRESS   from your own configuration, not from the API
 *   PROVIDER_STATE         the `fedora register` state file: quotes are signed only for its service
 *                          version and worker price. Without it, the worker runs jobs but signs no quotes.
 *   ALLOW_PRIVATE_TARGETS=1   local fixture only
 */
const env = process.env;
const need = (...keys: string[]) => {
  for (const k of keys) if (env[k]) return env[k] as string;
  throw new Error(`missing env ${keys.join(" or ")}`);
};

let quotes: { serviceVersions: Record<string, string> } | undefined;
if (env.PROVIDER_STATE) {
  const state = JSON.parse(readFileSync(env.PROVIDER_STATE, "utf8")) as {
    serviceVersionHash?: string;
    priceBaseUnits?: string;
  };
  if (!state.serviceVersionHash || !state.priceBaseUnits)
    throw new Error(`${env.PROVIDER_STATE} has no registered service version and price`);
  quotes = { serviceVersions: { [state.serviceVersionHash]: state.priceBaseUnits } };
}

const provider = createProvider({
  apiUrl: need("FEDORA_API_URL"),
  principalId: need("FEDORA_PRINCIPAL_ID", "PROVIDER_PRINCIPAL_ID"),
  clientSecret: need("FEDORA_CLIENT_SECRET", "PROVIDER_CLIENT_SECRET"),
  privateKey: need("PROVIDER_PRIVATE_KEY") as `0x${string}`,
  rpcUrl: need("QDAY_RPC_URL"),
  chainId: Number(need("CHAIN_ID")),
  escrow: need("ESCROW_ADDRESS") as `0x${string}`,
  handler: referenceHandler({ allowPrivate: env.ALLOW_PRIVATE_TARGETS === "1" }),
  ...(quotes ? { quotes } : {}),
  log: (msg, data) => console.log(JSON.stringify({ msg, ...data })),
});
process.on("SIGTERM", () => provider.stop());
process.on("SIGINT", () => provider.stop());
console.log(
  JSON.stringify({
    msg: "reference provider polling",
    address: provider.address,
    quoting: !!quotes,
  }),
);
await provider.startPolling();
