import type { Address, Hex } from "viem";
import { createScopedSigner, signerServer } from "../signer.ts";

/**
 * Runs the scoped signer (PRD §09, §15). It holds only the agent's job-funding key.
 * Env: SIGNER_PRIVATE_KEY, QDAY_RPC_URL, CHAIN_ID, VAULT_ADDRESS, MANDATE_IDS (comma-separated bytes32),
 * SIGNER_TOKEN (≥ 32 chars, shared with the agent), optional SIGNER_MAX_TOTAL_BASE_UNITS,
 * SIGNER_HOST (default 127.0.0.1) and SIGNER_PORT (default 8090).
 */
const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const signer = createScopedSigner({
  privateKey: need("SIGNER_PRIVATE_KEY") as Hex,
  rpcUrl: need("QDAY_RPC_URL"),
  policy: {
    chainId: Number(need("CHAIN_ID")),
    vault: need("VAULT_ADDRESS") as Address,
    mandateIds: need("MANDATE_IDS")
      .split(",")
      .map((m) => m.trim() as Hex)
      .filter(Boolean),
    ...(env.SIGNER_MAX_TOTAL_BASE_UNITS
      ? { maxTotalBaseUnits: BigInt(env.SIGNER_MAX_TOTAL_BASE_UNITS) }
      : {}),
  },
  log: (msg, data) => console.log(JSON.stringify({ msg, ...data })),
});
const host = env.SIGNER_HOST ?? "127.0.0.1";
const port = Number(env.SIGNER_PORT ?? 8090);
const server = signerServer(signer, need("SIGNER_TOKEN"));
server.listen(port, host, () =>
  console.log(
    JSON.stringify({ msg: "scoped signer listening", host, port, address: signer.address }),
  ),
);
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.close());
