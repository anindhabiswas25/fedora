import { FedoraError } from "@fedora/domain";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { Db } from "./db.ts";

/**
 * Tenant policy (plan Step 13; PRD v2 §19.1; ADR-015). A buyer organization's own allowlists, enforced
 * by the platform on every quote and mandate, and its rules for exporting evidence (E-03). An absent list
 * means "no restriction"; an empty list means "nothing allowed".
 */
export type DataClass = "public" | "internal" | "confidential" | "restricted";
const DATA_ORDER: Record<DataClass, number> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3,
};

export interface ExportDestination {
  /** An https origin, e.g. https://evidence.example.com. Paths under it are allowed. */
  origin: string;
  /** "tenant-private": an endpoint the tenant controls and has declared private; "public": anything else. */
  classification: "tenant-private" | "public";
  /** The highest evidence data class that may be sent there. */
  maxDataClass: DataClass;
}

export interface TenantPolicy {
  type: "fedora.tenant-policy";
  schemaVersion: "1.0";
  allowedCategories?: string[];
  allowedProviderOrgIds?: string[];
  allowedProfiles?: string[];
  allowedServiceVersionIds?: string[];
  allowedRuntimeTiers?: ("external" | "managed" | "private")[];
  maxDataClass?: DataClass;
  exportDestinations: ExportDestination[];
}

const list = (pattern: string) =>
  ({
    type: "array",
    maxItems: 200,
    uniqueItems: true,
    items: { type: "string", pattern },
  }) as const;
const dataClass = { enum: ["public", "internal", "confidential", "restricted"] } as const;

export const TENANT_POLICY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["type", "schemaVersion", "exportDestinations"],
  properties: {
    type: { const: "fedora.tenant-policy" },
    schemaVersion: { const: "1.0" },
    allowedCategories: list("^[a-z][a-z0-9_.-]{0,63}$"),
    allowedProviderOrgIds: list("^org_[A-Za-z0-9_]{1,64}$"),
    allowedProfiles: list("^[a-z][a-z0-9-]{0,63}$"),
    allowedServiceVersionIds: list("^sv_[A-Za-z0-9_]{1,64}$"),
    allowedRuntimeTiers: {
      type: "array",
      uniqueItems: true,
      items: { enum: ["external", "managed", "private"] },
    },
    maxDataClass: dataClass,
    exportDestinations: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["origin", "classification", "maxDataClass"],
        properties: {
          origin: {
            type: "string",
            pattern: "^(https://[A-Za-z0-9.-]{1,253}|http://127\\.0\\.0\\.1)(:[0-9]{1,5})?$",
          },
          classification: { enum: ["tenant-private", "public"] },
          maxDataClass: dataClass,
        },
      },
    },
  },
} as const;

const check = new Ajv2020({ strict: true, allErrors: true }).compile(TENANT_POLICY_SCHEMA);

export function policyIssues(p: unknown, allowLocalHttp = false): string[] {
  if (check(p)) {
    const t = p as TenantPolicy;
    // A public destination may only ever receive public evidence (E-03).
    const issues = t.exportDestinations
      .filter((d) => d.classification === "public" && d.maxDataClass !== "public")
      .map((d) => `${d.origin}: a public destination may receive public evidence only`);
    if (!allowLocalHttp)
      issues.push(
        ...t.exportDestinations
          .filter((d) => d.origin.startsWith("http://"))
          .map((d) => `${d.origin}: destinations must be https`),
      );
    return issues;
  }
  return (check.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`);
}

/** The default when a tenant has set nothing: no allowlist restriction, and no export destination. */
export const DEFAULT_POLICY: TenantPolicy = {
  type: "fedora.tenant-policy",
  schemaVersion: "1.0",
  exportDestinations: [],
};

export async function loadPolicy(
  db: Db,
  orgId: string,
): Promise<{ policy: TenantPolicy; version: number }> {
  const [r] = await db<{ policy: TenantPolicy; version: number }[]>`
    SELECT policy, version FROM tenant_policies WHERE org_id = ${orgId}`;
  return r ?? { policy: DEFAULT_POLICY, version: 0 };
}

/** Why the tenant's policy excludes this service version (empty: allowed). */
export function policyExclusions(
  p: TenantPolicy,
  v: {
    id: string;
    org_id: string;
    category_id: string;
    runtime_tier: string | null;
    visibility?: string;
    profiles: { id: string }[];
  },
  profileId: string | null,
): string[] {
  const out: string[] = [];
  if (p.allowedCategories && !p.allowedCategories.includes(v.category_id))
    out.push("TENANT_POLICY_CATEGORY");
  if (p.allowedProviderOrgIds && !p.allowedProviderOrgIds.includes(v.org_id))
    out.push("TENANT_POLICY_PROVIDER");
  if (p.allowedServiceVersionIds && !p.allowedServiceVersionIds.includes(v.id))
    out.push("TENANT_POLICY_SERVICE");
  // "private" counts only for a private-catalog service (a customer gateway); a public service that
  // declares it does not pass a private-only policy (security review, Step 14).
  const tier =
    v.runtime_tier === "private" && v.visibility !== "private"
      ? "unverified"
      : (v.runtime_tier ?? "external");
  if (p.allowedRuntimeTiers && !p.allowedRuntimeTiers.includes(tier as never))
    out.push("TENANT_POLICY_RUNTIME");
  if (p.allowedProfiles) {
    const ids = profileId ? [profileId] : v.profiles.map((x) => x.id);
    if (!ids.some((i) => p.allowedProfiles?.includes(i))) out.push("TENANT_POLICY_PROFILE");
  }
  return out;
}

export function dataClassAllowed(p: TenantPolicy, c: DataClass): boolean {
  return p.maxDataClass === undefined || DATA_ORDER[c] <= DATA_ORDER[p.maxDataClass];
}

/**
 * E-03: may evidence of `dataClass` go to `destination`? Only to an https URL under a destination the
 * tenant's policy lists, whose maxDataClass covers the evidence; anything non-public only to a
 * tenant-private destination. Returns the refusal reason, or null.
 */
export function exportRefusal(
  p: TenantPolicy,
  destination: string,
  c: DataClass,
  allowLocalHttp = false,
): string | null {
  let url: URL;
  try {
    url = new URL(destination);
  } catch {
    return "DESTINATION_INVALID";
  }
  const localHttp = allowLocalHttp && url.protocol === "http:" && url.hostname === "127.0.0.1";
  if ((url.protocol !== "https:" && !localHttp) || url.username || url.password)
    return "DESTINATION_INVALID";
  const d = p.exportDestinations.find((x) => x.origin === url.origin);
  if (!d) return "DESTINATION_NOT_APPROVED";
  if (c !== "public" && d.classification !== "tenant-private")
    return "PRIVATE_EVIDENCE_TO_PUBLIC_ENDPOINT";
  if (DATA_ORDER[c] > DATA_ORDER[d.maxDataClass]) return "DATA_CLASS_EXCEEDS_DESTINATION";
  return null;
}

export function assertPolicy(p: unknown, allowLocalHttp = false): TenantPolicy {
  const issues = policyIssues(p, allowLocalHttp);
  if (issues.length > 0)
    throw new FedoraError("VALIDATION_FAILED", "invalid tenant policy", { issues });
  return p as TenantPolicy;
}

/**
 * The same allowlists for a v1 (software.api, api-replay-v1) catalog row, so the v1 routes cannot be used
 * to get around a tenant's policy. Returns the reasons it is excluded (empty: allowed).
 */
export function v1PolicyExclusions(
  p: TenantPolicy,
  c: { serviceVersionId: string; orgId: string },
  dataClass: DataClass,
): string[] {
  const out = policyExclusions(
    p,
    {
      id: c.serviceVersionId,
      org_id: c.orgId,
      category_id: "software.api",
      // v1 versions are endpoint-backed external services; a declared tier is not trusted.
      runtime_tier: "external",
      profiles: [{ id: "api-replay-v1" }],
    },
    "api-replay-v1",
  );
  if (!dataClassAllowed(p, dataClass)) out.push("TENANT_POLICY_DATA_CLASS");
  return out;
}
