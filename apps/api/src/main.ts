import { startTelemetry, stopTelemetry } from "@fedora/telemetry";
import { buildApp } from "./app.ts";
import { prepareDatabase } from "./catalog-registry.ts";
import { createChain } from "./chain.ts";
import { loadConfig } from "./config.ts";
import { connect } from "./db.ts";

// OpenTelemetry (plan Step 16): exports only when OTEL_EXPORTER_OTLP_ENDPOINT is set.
startTelemetry({ service: "fedora-api" });

const config = loadConfig();
const sql = connect(config.databaseUrl);
await prepareDatabase(sql);
const chain = createChain(config);

// Fail fast on a misconfigured platform fee recipient: quotes would be rejected by the escrow.
const platform = (await chain.escrowPlatform()).toLowerCase();
if (platform !== config.platform) {
  throw new Error(`PLATFORM_FEE_ADDRESS ${config.platform} != JobEscrow.platform() ${platform}`);
}

const app = await buildApp({ config, sql, chain });
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await sql.end({ timeout: 5 });
    await stopTelemetry();
    process.exit(0);
  });
}
await app.listen({ port: config.port, host: config.host });
