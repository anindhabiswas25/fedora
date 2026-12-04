import { createProvider } from "@fedora/provider-sdk";
import { referenceHandler } from "./worker.ts";

/**
 * Runs the reference worker as a polling provider.
 * Env: FEDORA_API_URL, PROVIDER_PRINCIPAL_ID, PROVIDER_CLIENT_SECRET, PROVIDER_PRIVATE_KEY, QDAY_RPC_URL,
 * CHAIN_ID and ESCROW_ADDRESS (from your own configuration, not from the API),
 * ALLOW_PRIVATE_TARGETS=1 (local fixture only).
 */
const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const provider = createProvider({
  apiUrl: need("FEDORA_API_URL"),
  principalId: need("PROVIDER_PRINCIPAL_ID"),
  clientSecret: need("PROVIDER_CLIENT_SECRET"),
  privateKey: need("PROVIDER_PRIVATE_KEY") as `0x${string}`,
  rpcUrl: need("QDAY_RPC_URL"),
  chainId: Number(need("CHAIN_ID")),
  escrow: need("ESCROW_ADDRESS") as `0x${string}`,
  handler: referenceHandler({ allowPrivate: env.ALLOW_PRIVATE_TARGETS === "1" }),
  log: (msg, data) => console.log(JSON.stringify({ msg, ...data })),
});
process.on("SIGTERM", () => provider.stop());
process.on("SIGINT", () => provider.stop());
console.log(JSON.stringify({ msg: "reference provider polling", address: provider.address }));
await provider.startPolling();
