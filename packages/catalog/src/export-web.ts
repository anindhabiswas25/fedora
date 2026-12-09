/**
 * Exports the public catalog the web app (landing/) renders: the reviewed category definitions, the
 * reviewed profile descriptors with their input and acceptance JSON Schemas, and the evidenced statuses,
 * published service versions and settled job counts from one registry snapshot. Nothing is asserted here;
 * every value comes from reviewed code or the committed snapshot, so the public pages never hand-type a
 * status, a count or a transaction hash.
 *
 *   pnpm catalog:web           # writes landing/data/catalog.json
 *   pnpm catalog:web:check   # fails if the committed file is stale
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { catalogRows, type RegistrySnapshot } from "./generated.ts";
import { CATEGORY_CATALOG, REVIEWED_PROFILES } from "./index.ts";

const root = path.join(import.meta.dirname, "../../..");
const SNAPSHOT_REL = "docs/release-evidence/aevum-registry-snapshot.json";
const SNAPSHOT = path.join(root, SNAPSHOT_REL);
const OUT = path.join(root, "landing/data/catalog.json");

const snapshot = JSON.parse(await readFile(SNAPSHOT, "utf8")) as RegistrySnapshot;
const rows = catalogRows(snapshot);

const catalog = {
  type: "fedora.web-catalog",
  schemaVersion: "1.0",
  source: { snapshot: SNAPSHOT_REL, takenAt: snapshot.takenAt, chainIds: snapshot.chainIds },
  categories: CATEGORY_CATALOG.map((e) => {
    const row = rows.find((r) => r.categoryId === e.definition.categoryId);
    if (!row) throw new Error(`no catalog row for ${e.definition.categoryId}`);
    return {
      categoryId: e.definition.categoryId,
      displayName: e.definition.displayName,
      description: e.definition.description,
      allowedRiskTiers: e.definition.allowedRiskTiers,
      capabilities: e.definition.capabilities,
      defaultProfileId: e.definition.defaultProfileId,
      planStep: e.planStep,
      label: row.label,
      codeStatus: row.codeStatus,
      codeEvidence: row.codeEvidence,
      registryStatus: row.registryStatus,
      registryEvidence: row.registryEvidence,
      profiles: row.profiles,
      liveServices: row.liveServices,
      settledOnChain: row.settledOnChain,
      missingGates: row.missingGates,
    };
  }),
  profiles: REVIEWED_PROFILES.map((p) => {
    const d = p.plugin.descriptor;
    const reg = snapshot.profiles.find(
      (x) => x.profileId === d.profileId && x.version === d.version,
    );
    return {
      profileId: d.profileId,
      version: d.version,
      hash: reg?.hash ?? null,
      description: d.description,
      categoryIds: d.categoryIds,
      assuranceModes: d.assuranceModes,
      maxRisk: d.maxRisk,
      supportedRuntimes: d.supportedRuntimes,
      requiredArtifacts: d.requiredArtifacts,
      allowedOperations: d.allowedOperations,
      qualification: d.qualification,
      codeStatus: p.initialStatus,
      registryStatus: reg?.status ?? null,
      evidence: reg?.evidence ?? ("initialEvidence" in p ? p.initialEvidence : null) ?? null,
      inputSchema: p.plugin.schemas.input,
      acceptanceSchema: p.plugin.schemas.acceptance,
    };
  }),
  services: snapshot.services,
  jobs: snapshot.jobs,
};

const text = `${JSON.stringify(catalog, null, 2)}\n`;
if (process.argv.includes("--check")) {
  const current = await readFile(OUT, "utf8").catch(() => "");
  if (current !== text) {
    console.error("landing/data/catalog.json is stale; run: pnpm catalog:web");
    process.exit(1);
  }
  console.log(`${OUT} is current`);
} else {
  await writeFile(OUT, text);
  console.log(
    `wrote ${OUT}: ${catalog.categories.length} categories, ${catalog.profiles.length} profiles, ${catalog.services.length} services`,
  );
}
