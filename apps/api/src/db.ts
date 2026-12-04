import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

export type Sql = postgres.Sql;
/** A transaction handle; same query interface as Sql. */
export type Tx = postgres.TransactionSql;
/** Either a pool or a transaction: helpers that write audit/outbox rows accept both. */
export type Db = Sql | Tx;

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../database/migrations",
);

export function connect(url: string, options: { max?: number } = {}): Sql {
  return postgres(url, {
    max: options.max ?? 10,
    onnotice: () => {},
    // NUMERIC(78,0) and int8 stay strings; callers convert with BigInt() explicitly.
    types: { bigint: postgres.BigInt },
  });
}

/**
 * Applies database/migrations/*.sql in name order, once each, under an advisory lock so concurrent
 * starters cannot race. Applied migrations are checksummed; editing one after it ran is an error.
 */
export async function migrate(sql: Sql): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(4805)`;
    await tx`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
    const done = new Map(
      (
        await tx<{ name: string; checksum: string }[]>`SELECT name, checksum FROM schema_migrations`
      ).map((r) => [r.name, r.checksum]),
    );
    for (const file of files) {
      const body = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      const checksum = createHash("sha256").update(body).digest("hex");
      const prior = done.get(file);
      if (prior !== undefined) {
        if (prior !== checksum)
          throw new Error(`migration ${file} was modified after it was applied`);
        continue;
      }
      await tx.unsafe(body);
      await tx`INSERT INTO schema_migrations (name, checksum) VALUES (${file}, ${checksum})`;
      applied.push(file);
    }
  });
  return applied;
}
