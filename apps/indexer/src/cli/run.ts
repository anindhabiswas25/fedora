import { connect } from "@fedora/api/db";
import { startTelemetry } from "@fedora/telemetry";
import { createPublicClient, http, isAddress, type PublicClient } from "viem";
import { createIndexer } from "../indexer.ts";

// OpenTelemetry (plan Step 16): exports only when OTEL_EXPORTER_OTLP_ENDPOINT is set.
startTelemetry({ service: "fedora-indexer" });

/**
 * Indexer process (PRD §23). Env: DATABASE_URL, QDAY_RPC_URL, CHAIN_ID, ESCROW_ADDRESS,
 * ESCROW_START_BLOCK (deployment block), CONFIRMATIONS (default 3, ADR-005), POLL_MS (default 1000).
 */
const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const escrow = need("ESCROW_ADDRESS");
if (!isAddress(escrow)) throw new Error("ESCROW_ADDRESS is not an address");
const sql = connect(need("DATABASE_URL"), { max: 4 });
const client = createPublicClient({ transport: http(need("QDAY_RPC_URL"), { timeout: 10_000 }) });
const indexer = createIndexer({
  sql,
  client: client as PublicClient,
  chainId: Number(env.CHAIN_ID ?? 44005),
  escrow,
  confirmations: Number(env.CONFIRMATIONS ?? 3),
  startBlock: BigInt(need("ESCROW_START_BLOCK")),
  log: (msg, data) => console.log(JSON.stringify({ msg, ...data })),
});
const pollMs = Number(env.POLL_MS ?? 1000);
let stopping = false;
process.on("SIGTERM", () => (stopping = true));
process.on("SIGINT", () => (stopping = true));
while (!stopping) {
  try {
    await indexer.catchUp(50);
    await indexer.reconcileFundingSubmissions();
  } catch (e) {
    console.error(JSON.stringify({ msg: "scan failed; will retry", error: (e as Error).message }));
  }
  await new Promise((r) => setTimeout(r, pollMs));
}
await sql.end({ timeout: 5 });
