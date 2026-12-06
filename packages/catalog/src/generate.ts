import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type RegistrySnapshot, renderCapabilityCatalog } from "./generated.ts";

/**
 * Writes docs/capability-catalog.md from the reviewed code and the committed registry snapshot.
 * Refresh the snapshot first from a running stack (see scripts/catalog-snapshot.sql).
 */
const root = path.join(import.meta.dirname, "../../..");
export const SNAPSHOT_PATH = path.join(root, "docs/release-evidence/aevum-registry-snapshot.json");
export const CATALOG_PATH = path.join(root, "docs/capability-catalog.md");
const snapshot = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8")) as RegistrySnapshot;
writeFileSync(CATALOG_PATH, renderCapabilityCatalog(snapshot));
