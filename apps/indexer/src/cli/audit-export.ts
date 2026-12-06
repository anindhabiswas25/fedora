import { writeFile } from "node:fs/promises";
import { connect } from "@fedora/api/db";
import { canonicalize } from "@fedora/domain";
import { startTelemetry, stopTelemetry } from "@fedora/telemetry";
import { createPublicClient, http, isAddress, type PublicClient } from "viem";
import { buildAuditExport } from "../reconcile.ts";

// OpenTelemetry (plan Step 16): exports only when OTEL_EXPORTER_OTLP_ENDPOINT is set.
startTelemetry({ service: "fedora-audit-export" });

/**
 * Audit export reconciled with the chain (plan Step 16). Env: DATABASE_URL, QDAY_RPC_URL, CHAIN_ID,
 * ESCROW_ADDRESS, ESCROW_START_BLOCK, CONFIRMATIONS (default 3). Optional AT_BLOCK fixes the snapshot.
 * Usage: node src/cli/audit-export.ts [out.json]. Writes the canonical document (stdout without a path)
 * and prints a one-line summary on stderr. Exit code 0 when it reconciles, 2 on any discrepancy.
 */
const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};
const escrow = need("ESCROW_ADDRESS");
if (!isAddress(escrow)) throw new Error("ESCROW_ADDRESS is not an address");
const sql = connect(need("DATABASE_URL"), { max: 2 });
try {
  const { doc, sha256 } = await buildAuditExport({
    sql,
    client: createPublicClient({
      transport: http(need("QDAY_RPC_URL"), { timeout: 20_000 }),
    }) as PublicClient,
    chainId: Number(env.CHAIN_ID ?? 44005),
    escrow,
    fromBlock: BigInt(need("ESCROW_START_BLOCK")),
    confirmations: Number(env.CONFIRMATIONS ?? 3),
    ...(env.AT_BLOCK ? { atBlock: BigInt(env.AT_BLOCK) } : {}),
  });
  const out = process.argv[2];
  if (out) await writeFile(out, canonicalize(doc));
  else process.stdout.write(`${canonicalize(doc)}\n`);
  console.error(
    JSON.stringify({
      msg: doc.ok ? "audit export reconciles with the chain" : "audit export has discrepancies",
      sha256,
      toBlock: doc.range.toBlock,
      jobs: doc.jobs.length,
      transfers: doc.transfers.length,
      discrepancies: doc.discrepancies.length,
    }),
  );
  process.exitCode = doc.ok ? 0 : 2;
} finally {
  await sql.end({ timeout: 5 });
  await stopTelemetry();
}
