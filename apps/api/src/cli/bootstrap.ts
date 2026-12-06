import { newId } from "@fedora/domain";
import { audit } from "../audit.ts";
import { hashToken, newToken } from "../auth.ts";
import { prepareDatabase } from "../catalog-registry.ts";
import { connect, type Sql } from "../db.ts";

/**
 * Creates the platform organization and a service principal for the qualification runner (scope
 * qualifications:record), or with `--catalog-operator` one that moves catalog statuses on evidence
 * (scope catalog:write). Prints the client secret once. Safe to re-run: it reuses the platform org.
 */
export async function bootstrapPlatform(
  sql: Sql,
  name = "qualification-runner",
  scopes: string[] = ["qualifications:record", "audit:read"],
) {
  return sql.begin(async (tx) => {
    let [org] = await tx<
      { id: string }[]
    >`SELECT id FROM organizations WHERE kind = 'platform' ORDER BY id LIMIT 1`;
    if (!org) {
      org = { id: newId("org") };
      await tx`INSERT INTO organizations (id, kind, name) VALUES (${org.id}, 'platform', 'Fedora platform')`;
    }
    const principalId = newId("prn");
    const clientSecret = newToken("fk");
    await tx`INSERT INTO principals (id, kind, org_id, name, scopes, secret_hash)
             VALUES (${principalId}, 'service', ${org.id}, ${name}, ${scopes}, ${hashToken(clientSecret)})`;
    await audit(tx, {
      orgId: org.id,
      actorId: null,
      action: "principal.bootstrapped",
      decision: "INFO",
      subject: principalId,
      correlationId: "bootstrap",
      metadata: { scopes },
    });
    return { orgId: org.id, principalId, clientSecret, scopes };
  });
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const sql = connect(url, { max: 1 });
  await prepareDatabase(sql);
  const r = process.argv.includes("--catalog-operator")
    ? await bootstrapPlatform(sql, "catalog-operator", ["catalog:write", "audit:read"])
    : await bootstrapPlatform(sql);
  console.log(JSON.stringify(r, null, 2));
  console.error("Store clientSecret now; it is not shown again.");
  await sql.end();
}
