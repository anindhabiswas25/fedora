/**
 * The public catalog: generated from reviewed code and the committed Aevum registry snapshot by
 * `pnpm catalog:web` (packages/catalog/src/export-web.ts). Nothing here is typed by hand, so a public page
 * can never show a status, a count or a transaction hash that the repository does not record.
 */
import raw from "@/data/catalog.json";

export type StatusLabel =
  | "PLANNED"
  | "IMPLEMENTED"
  | "TESTED_LOCAL"
  | "TESTED_AEVUM"
  | "ACTIVE_TESTNET"
  | "APPROVED_PILOT"
  | "SUSPENDED";

export interface Category {
  categoryId: string;
  displayName: string;
  description: string;
  allowedRiskTiers: string[];
  capabilities: { capabilityId: string; description: string }[];
  defaultProfileId: string;
  planStep: number;
  label: StatusLabel;
  codeStatus: string;
  codeEvidence: string | null;
  registryStatus: string | null;
  registryEvidence: string | null;
  profiles: string[];
  liveServices: number;
  settledOnChain: { completed: number; rejected: number; expired: number; lastFinalTx: string | null };
  missingGates: string[];
}

export interface JsonSchema {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  format?: string;
  default?: unknown;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  additionalProperties?: boolean | JsonSchema;
  $ref?: string;
  [k: string]: unknown;
}

export interface Profile {
  profileId: string;
  version: string;
  hash: string | null;
  description: string;
  categoryIds: string[];
  assuranceModes: string[];
  maxRisk: string;
  supportedRuntimes: string[];
  requiredArtifacts: string[];
  allowedOperations: string[];
  qualification: { goldSetHash?: string; minCases?: number; minRepeats?: number } & Record<string, unknown>;
  codeStatus: string;
  registryStatus: string | null;
  evidence: string | null;
  inputSchema: JsonSchema;
  acceptanceSchema: JsonSchema;
}

export interface PublishedService {
  categoryId: string;
  status: string;
  schemaVersion: string;
  runtimeTier: string | null;
  operator: string;
  version: string;
  serviceVersionHash: string;
  publishedAt: string;
}

export interface SettledJobs {
  categoryId: string;
  status: string;
  count: number;
  lastFinalTx: string | null;
  lastFinalAt: number | null;
}

interface Catalog {
  source: { snapshot: string; takenAt: string; chainIds: number[] };
  categories: Category[];
  profiles: Profile[];
  services: PublishedService[];
  jobs: SettledJobs[];
}

const catalog = raw as unknown as Catalog;

export const SNAPSHOT = catalog.source;
export const CATEGORIES: readonly Category[] = catalog.categories;
export const PROFILES: readonly Profile[] = catalog.profiles;
export const SETTLED: readonly SettledJobs[] = catalog.jobs;

/** A published service version, as the public sees it. Its public id is its immutable version hash. */
export interface PublicService extends PublishedService {
  id: string;
  category: Category;
  profile: Profile | null;
}

export const SERVICES: readonly PublicService[] = catalog.services.map((s) => {
  const category = catalog.categories.find((c) => c.categoryId === s.categoryId);
  if (!category) throw new Error(`service in unknown category ${s.categoryId}`);
  const profile = catalog.profiles.find((p) => p.profileId === category.defaultProfileId) ?? null;
  return { ...s, id: s.serviceVersionHash.toLowerCase(), category, profile };
});

export const category = (id: string) => CATEGORIES.find((c) => c.categoryId === id);
export const service = (id: string) => SERVICES.find((s) => s.id === id.toLowerCase());
export const profile = (id: string) => PROFILES.find((p) => p.profileId === id);
export const servicesIn = (categoryId: string) => SERVICES.filter((s) => s.categoryId === categoryId);
export const settledIn = (categoryId: string) => SETTLED.filter((j) => j.categoryId === categoryId);

/** Providers as recorded on published versions. The name is the organization's own registration. */
export const PROVIDERS = [...new Set(SERVICES.map((s) => s.operator))].map((name) => ({
  id: slug(name),
  name,
  services: SERVICES.filter((s) => s.operator === name),
}));
export const provider = (id: string) => PROVIDERS.find((p) => p.id === id);

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "provider";
}

/** The server's rule (packages/domain HIREABLE_STATUSES): planned or merely implemented is never hireable. */
const HIREABLE: ReadonlySet<string> = new Set(["TESTED_LOCAL", "TESTED_AEVUM", "ACTIVE_TESTNET", "APPROVED_PILOT"]);

/** A category can take a new job only with a hireable status and a published, active service version. */
export function isHireable(c: Category): boolean {
  return HIREABLE.has(c.label) && c.liveServices > 0;
}

/** Category families, from the category id's namespace (registry metadata, not a hand-kept list). */
export function families(): { id: string; categories: Category[] }[] {
  const out = new Map<string, Category[]>();
  for (const c of CATEGORIES) {
    const f = c.categoryId.split(".")[0] ?? c.categoryId;
    out.set(f, [...(out.get(f) ?? []), c]);
  }
  return [...out.entries()].map(([id, categories]) => ({ id, categories }));
}

/**
 * The last smoke runs on Aevum quoted every category at the same fixed terms. They are evidence of what was
 * quoted then, not a price list: a price is only ever fixed by a provider-signed quote.
 */
export const LAST_QUOTED_TERMS = {
  totalBaseUnits: 200_000n,
  workerBaseUnits: 160_000n,
  evaluatorBaseUnits: 25_000n,
  platformBaseUnits: 15_000n,
  evidence: "release-evidence/aevum-smoke-research-content",
};
