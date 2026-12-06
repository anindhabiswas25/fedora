import {
  CATEGORY_CATALOG,
  type CatalogEntry,
  LEGACY_V1_MAPPING,
  REVIEWED_PROFILES,
} from "@fedora/catalog";
import {
  type CatalogStatusValue,
  canonicalize,
  catalogStatusNeedsEvidence,
  FedoraError,
  newId,
} from "@fedora/domain";
import { categoryHash, profileVersionHash } from "@fedora/qday";
import {
  assertValid,
  type CategoryDefinition,
  type ProfileVersionDocument,
  profileVersionIssues,
} from "@fedora/schemas";
import { type Db, migrate, type Sql } from "./db.ts";

/** A reviewed profile version shipped with a plugin (Step 4 onward). */
export interface ProfileSeed {
  document: ProfileVersionDocument;
  initialStatus: CatalogStatusValue;
  initialEvidence?: string;
}

/** The reviewed code the registry is synchronized from at deploy time (ADR-010 §5: static registration). */
export interface RegistrySeed {
  categories: readonly CatalogEntry[];
  profiles: readonly ProfileSeed[];
}

/** The reviewed catalog and the descriptors of the reviewed profile plugins. */
export const DEFAULT_REGISTRY_SEED: RegistrySeed = {
  categories: CATEGORY_CATALOG,
  profiles: REVIEWED_PROFILES.map((p) => ({
    document: p.plugin.descriptor,
    initialStatus: p.initialStatus,
    // A profile seeded below `tested_local` (e.g. `implemented`) carries no evidence.
    ...("initialEvidence" in p ? { initialEvidence: p.initialEvidence } : {}),
  })),
};

export interface SyncReport {
  categoriesAdded: string[];
  profileVersionsAdded: string[];
  v1VersionsBackfilled: number;
}

/**
 * Inserts reviewed categories and profile versions the registry has not seen, and refuses to start if a
 * stored one differs from the code: published definitions are immutable, so a changed definition needs a
 * new category or a new profile version. Status is never changed here except to seed a new row.
 */
export async function syncRegistry(
  sql: Sql,
  seed: RegistrySeed = DEFAULT_REGISTRY_SEED,
): Promise<SyncReport> {
  return sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(4806)`;
    const categoriesAdded: string[] = [];
    for (const entry of seed.categories) {
      if (await syncCategory(tx, entry)) categoriesAdded.push(entry.definition.categoryId);
    }
    const profileVersionsAdded: string[] = [];
    for (const p of seed.profiles) {
      const id = await syncProfile(tx, p);
      if (id) profileVersionsAdded.push(`${p.document.profileId}@${p.document.version}`);
    }
    const v1VersionsBackfilled = await backfillV1(tx);
    return { categoriesAdded, profileVersionsAdded, v1VersionsBackfilled };
  });
}

function seedStatus(
  what: string,
  status: CatalogStatusValue,
  evidence: string | undefined,
): string | null {
  if (status === "approved_pilot")
    throw new Error(`${what}: approved_pilot is never seeded from code`);
  if (catalogStatusNeedsEvidence(status) && status !== "suspended" && !evidence?.trim())
    throw new Error(`${what}: initial status ${status} needs evidence`);
  return evidence?.trim() || null;
}

async function syncCategory(tx: Db, entry: CatalogEntry): Promise<boolean> {
  const def: CategoryDefinition = assertValid("v2/category", entry.definition);
  const hash = categoryHash(def);
  const [existing] = await tx<{ category_hash: string }[]>`
    SELECT category_hash FROM categories WHERE category_id = ${def.categoryId}`;
  if (existing) {
    if (existing.category_hash !== hash) {
      throw new Error(
        `category ${def.categoryId} differs from the registered definition (${existing.category_hash}); ` +
          "categories are immutable: register a new category instead",
      );
    }
    return false;
  }
  const evidence = seedStatus(
    `category ${def.categoryId}`,
    entry.initialStatus,
    entry.initialEvidence,
  );
  await tx`INSERT INTO categories (category_id, definition, definition_jcs, category_hash, status, status_evidence)
           VALUES (${def.categoryId}, ${tx.json(def as never)}, ${canonicalize(def)}, ${hash},
                   ${entry.initialStatus}, ${evidence})`;
  for (const c of def.capabilities) {
    await tx`INSERT INTO category_capabilities (category_id, capability_id, description)
             VALUES (${def.categoryId}, ${c.capabilityId}, ${c.description})`;
  }
  await tx`INSERT INTO catalog_status_events (subject_kind, subject_id, from_status, to_status, evidence)
           VALUES ('category', ${def.categoryId}, NULL, ${entry.initialStatus}, ${evidence})`;
  return true;
}

async function syncProfile(tx: Db, p: ProfileSeed): Promise<string | null> {
  const doc = assertValid("v2/profile-version", p.document);
  const issues = profileVersionIssues(doc);
  if (issues.length > 0)
    throw new Error(`profile ${doc.profileId}@${doc.version}: ${JSON.stringify(issues)}`);
  const hash = profileVersionHash(doc);
  const [existing] = await tx<{ id: string; profile_version_hash: string }[]>`
    SELECT id, profile_version_hash FROM profile_versions
     WHERE profile_id = ${doc.profileId} AND version = ${doc.version}`;
  if (existing) {
    if (existing.profile_version_hash !== hash) {
      throw new Error(
        `profile ${doc.profileId}@${doc.version} differs from the registered version; ` +
          "profile versions are immutable: publish a new version",
      );
    }
    return null;
  }
  for (const c of doc.categoryIds) {
    const [cat] = await tx`SELECT 1 FROM categories WHERE category_id = ${c}`;
    if (!cat) throw new Error(`profile ${doc.profileId}@${doc.version}: unknown category ${c}`);
  }
  const evidence = seedStatus(
    `profile ${doc.profileId}@${doc.version}`,
    p.initialStatus,
    p.initialEvidence,
  );
  const [major, minor, patch] = doc.version.split(".").map(Number) as [number, number, number];
  const id = newId("pv");
  await tx`INSERT INTO profile_versions (id, profile_id, version, version_major, version_minor, version_patch,
                                         document, document_jcs, profile_version_hash, max_risk, status, status_evidence)
           VALUES (${id}, ${doc.profileId}, ${doc.version}, ${major}, ${minor}, ${patch},
                   ${tx.json(doc as never)}, ${canonicalize(doc)}, ${hash}, ${doc.maxRisk},
                   ${p.initialStatus}, ${evidence})`;
  for (const c of doc.categoryIds) {
    await tx`INSERT INTO profile_version_categories (profile_version_id, category_id) VALUES (${id}, ${c})`;
  }
  await tx`INSERT INTO catalog_status_events (subject_kind, subject_id, from_status, to_status, evidence)
           VALUES ('profile_version', ${id}, NULL, ${p.initialStatus}, ${evidence})`;
  return id;
}

/**
 * ADR-010 §8: link v1 service versions to their category, only for the exact (capability, evaluation
 * profile) pairs in LEGACY_V1_MAPPING whose category is registered. Fills NULL columns once; the
 * immutability trigger forbids changing them afterwards. `versionId` limits it to one row.
 */
export async function backfillV1(db: Db, versionId?: string): Promise<number> {
  let total = 0;
  for (const m of LEGACY_V1_MAPPING) {
    const rows = await db<{ id: string }[]>`
      UPDATE service_versions sv SET category_id = ${m.categoryId}, category_source = 'v1_backfill'
        FROM services s
       WHERE s.id = sv.service_id AND sv.schema_version = '1.0' AND sv.category_id IS NULL
         AND s.capability = ${m.capability}
         AND sv.manifest->>'capability' = ${m.capability}
         AND sv.manifest->>'evaluationProfile' = ${m.evaluationProfile}
         AND EXISTS (SELECT 1 FROM categories c WHERE c.category_id = ${m.categoryId})
         ${versionId ? db`AND sv.id = ${versionId}` : db``}
      RETURNING sv.id`;
    for (const r of rows) {
      await db`INSERT INTO service_version_profiles (service_version_id, profile_id)
               VALUES (${r.id}, ${m.evaluationProfile}) ON CONFLICT DO NOTHING`;
      await db`INSERT INTO service_version_capabilities (service_version_id, category_id, capability_id)
               VALUES (${r.id}, ${m.categoryId}, ${m.capabilityId}) ON CONFLICT DO NOTHING`;
    }
    await db`UPDATE services SET category_id = ${m.categoryId}
              WHERE category_id IS NULL AND capability = ${m.capability}
                AND EXISTS (SELECT 1 FROM categories c WHERE c.category_id = ${m.categoryId})
                ${versionId ? db`AND id = (SELECT service_id FROM service_versions WHERE id = ${versionId})` : db``}`;
    total += rows.length;
  }
  return total;
}

/** Applies migrations, then synchronizes the reviewed catalog. Every process that migrates calls this. */
export async function prepareDatabase(
  sql: Sql,
  seed: RegistrySeed = DEFAULT_REGISTRY_SEED,
): Promise<{ applied: string[]; registry: SyncReport }> {
  const applied = await migrate(sql);
  return { applied, registry: await syncRegistry(sql, seed) };
}

/** Throws a 404-style error the /v2 routes share. */
export function unknownCategory(categoryId: string): FedoraError {
  return new FedoraError("UNKNOWN_CATEGORY", `unknown category ${categoryId}`, { categoryId });
}
