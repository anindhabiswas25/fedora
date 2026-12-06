#!/usr/bin/env node
/**
 * Runs the customer gateway: outbound polling only. Configuration from the customer's environment:
 *   FEDORA_API, PRINCIPAL_ID, CLIENT_SECRET        the provider service principal (jobs, quote signing)
 *   PROVIDER_KEY, RPC_URL, CHAIN_ID, ESCROW         the provider's on-chain identity (quotes, submission)
 *   GATEWAY_KEY                                     the gateway's own receipt key (never sent anywhere)
 *   GATEWAY_POLICY, GATEWAY_DATA_DIR, GATEWAY_RETENTION_DIR, GATEWAY_AUDIT_LOG
 *   QUOTE_PRICES                                    {"<serviceVersionHash>": "<base units>"}
 */
import { readFileSync } from "node:fs";
import { createProvider } from "@fedora/provider-sdk";
import type { Hex } from "viem";
import { createGatewayHandler } from "./gateway.ts";

const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const gw = createGatewayHandler({
  policy: JSON.parse(readFileSync(need("GATEWAY_POLICY"), "utf8")),
  dataDir: need("GATEWAY_DATA_DIR"),
  retentionDir: need("GATEWAY_RETENTION_DIR"),
  auditPath: need("GATEWAY_AUDIT_LOG"),
  gatewayKey: need("GATEWAY_KEY") as Hex,
});
const provider = createProvider({
  apiUrl: need("FEDORA_API"),
  principalId: need("PRINCIPAL_ID"),
  clientSecret: need("CLIENT_SECRET"),
  privateKey: need("PROVIDER_KEY") as Hex,
  rpcUrl: need("RPC_URL"),
  chainId: Number(need("CHAIN_ID")),
  escrow: need("ESCROW") as Hex,
  apiVersion: "2.0",
  quotes: { serviceVersions: JSON.parse(env.QUOTE_PRICES ?? "{}") },
  handler: gw.handle,
});
process.stderr.write(`fedora-gateway ${gw.address} policy ${gw.policyHash}\n`);
for (;;) {
  await provider.signPendingQuotes();
  await provider.pollOnce();
  await new Promise((r) => setTimeout(r, 2_000));
}
