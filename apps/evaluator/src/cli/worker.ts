import { ArtifactVault, fsBlobStore } from "@fedora/api/artifacts";
import { connect } from "@fedora/api/db";
import { redisConnection } from "@fedora/orchestrator";
import { startTelemetry } from "@fedora/telemetry";
import { createPublicClient, type Hex, http, isAddress, type PublicClient } from "viem";
import { createEvaluatorWorker } from "../worker.ts";

// OpenTelemetry (plan Step 16): exports only when OTEL_EXPORTER_OTLP_ENDPOINT is set.
startTelemetry({ service: "fedora-evaluator" });

/**
 * Evaluator worker process. Env: DATABASE_URL, REDIS_URL, QDAY_RPC_URL, CHAIN_ID, ESCROW_ADDRESS,
 * EVALUATOR_PRIVATE_KEY (the evaluator's own signing key; it never sends transactions),
 * ARTIFACT_DIR and ARTIFACT_MASTER_KEY (same store as the API), ALLOW_PRIVATE_TARGETS=1 for local
 * fixture targets only (refused on chain 44005).
 */
const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const chainId = Number(env.CHAIN_ID ?? 44005);
const escrow = need("ESCROW_ADDRESS");
if (!isAddress(escrow)) throw new Error("ESCROW_ADDRESS is not an address");
const allowPrivateTargets = env.ALLOW_PRIVATE_TARGETS === "1";
if (allowPrivateTargets && chainId === 44005)
  throw new Error("ALLOW_PRIVATE_TARGETS is refused on chain 44005");
// ADR-011: plain runc for code jobs only by explicit opt-in, never on the public testnet.
const sandboxAllowRunc = env.SANDBOX_ALLOW_RUNC === "1";
if (sandboxAllowRunc && chainId === 44005)
  throw new Error("SANDBOX_ALLOW_RUNC is refused on chain 44005");
const sql = connect(need("DATABASE_URL"), { max: 4 });
const worker = createEvaluatorWorker({
  sql,
  client: createPublicClient({
    transport: http(need("QDAY_RPC_URL"), { timeout: 10_000 }),
  }) as PublicClient,
  artifacts: new ArtifactVault(
    Buffer.from(need("ARTIFACT_MASTER_KEY").replace(/^0x/, ""), "hex"),
    fsBlobStore(env.ARTIFACT_DIR ?? ".data/artifacts"),
  ),
  escrow,
  chainId,
  privateKey: need("EVALUATOR_PRIVATE_KEY") as Hex,
  allowPrivateTargets,
  sandboxAllowRunc,
  log: (msg, data) => console.log(JSON.stringify({ msg, ...data })),
});
const running = worker.start({
  connection: redisConnection(),
  ...(env.QUEUE_PREFIX ? { prefix: env.QUEUE_PREFIX } : {}),
});
console.log(JSON.stringify({ msg: "evaluator worker started", evaluator: worker.address }));
const stop = async () => {
  await running.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
