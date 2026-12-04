import { buildApp } from "./app.ts";
import { createChain } from "./chain.ts";
import { loadConfig } from "./config.ts";
import { connect, migrate } from "./db.ts";

const config = loadConfig();
const sql = connect(config.databaseUrl);
await migrate(sql);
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
    process.exit(0);
  });
}
await app.listen({ port: config.port, host: config.host });
