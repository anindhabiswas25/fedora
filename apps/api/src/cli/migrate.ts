import { prepareDatabase } from "../catalog-registry.ts";
import { connect } from "../db.ts";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const sql = connect(url, { max: 1 });
const { applied, registry } = await prepareDatabase(sql);
console.log(applied.length ? `applied: ${applied.join(", ")}` : "database is up to date");
console.log(`registry: ${JSON.stringify(registry)}`);
await sql.end();
