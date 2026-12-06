import { connect } from "@fedora/api/db";
import { startTelemetry } from "@fedora/telemetry";
import { createPublicClient, type Hex, http, isAddress, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createDispatcher, createEventConsumer } from "../events.ts";
import { createHandlers } from "../handlers.ts";
import { createKeeper } from "../keeper.ts";
import { redisConnection } from "../redis.ts";

// OpenTelemetry (plan Step 16): exports only when OTEL_EXPORTER_OTLP_ENDPOINT is set.
startTelemetry({ service: "fedora-orchestrator" });

/**
 * Orchestrator process: outbox dispatcher, event consumers and the deadline keeper.
 * Env: DATABASE_URL, REDIS_URL, QDAY_RPC_URL, CHAIN_ID, ESCROW_ADDRESS, KEEPER_PRIVATE_KEY (pays gas for
 * relayed settle/expire/claim calls; it has no special rights), POLL_MS (default 1000), QUEUE_LOCK_MS
 * (crash recovery: a dead consumer's job is retaken after this; default 30000) and OUTBOX_LEASE_S
 * (a dead dispatcher's batch is republished after this; default 30).
 */
const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const escrow = need("ESCROW_ADDRESS");
if (!isAddress(escrow)) throw new Error("ESCROW_ADDRESS is not an address");
const sql = connect(need("DATABASE_URL"), { max: 6 });
const queue = {
  connection: redisConnection(),
  ...(env.QUEUE_PREFIX ? { prefix: env.QUEUE_PREFIX } : {}),
};
const rpcUrl = need("QDAY_RPC_URL");
const client = createPublicClient({ transport: http(rpcUrl, { timeout: 10_000 }) }) as PublicClient;
const log = (msg: string, data?: Record<string, unknown>) =>
  console.log(JSON.stringify({ msg, ...data }));

const dispatcher = createDispatcher({
  sql,
  queue,
  ...(env.OUTBOX_LEASE_S ? { leaseSeconds: Number(env.OUTBOX_LEASE_S) } : {}),
});
const { handlers, close: closeHandlers } = createHandlers({ queue });
const consumer = createEventConsumer({ sql, queue, handlers });
const keeper = createKeeper({
  sql,
  client,
  account: privateKeyToAccount(need("KEEPER_PRIVATE_KEY") as Hex),
  rpcUrl,
  chainId: Number(env.CHAIN_ID ?? 44005),
  escrow,
  log,
});
const pollMs = Number(env.POLL_MS ?? 1000);
let stopping = false;
process.on("SIGTERM", () => (stopping = true));
process.on("SIGINT", () => (stopping = true));
while (!stopping) {
  try {
    while ((await dispatcher.publishOnce()) > 0) {}
    await keeper.tick();
  } catch (e) {
    log("orchestrator tick failed; will retry", { error: (e as Error).message });
  }
  await new Promise((r) => setTimeout(r, pollMs));
}
await consumer.close();
await closeHandlers();
await dispatcher.close();
await sql.end({ timeout: 5 });
