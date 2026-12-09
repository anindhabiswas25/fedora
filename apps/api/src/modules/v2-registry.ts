import {
  type CatalogStatusValue,
  canonicalize,
  canTransitionProvider,
  catalogTransitionError,
  FedoraError,
  isHireableStatus,
  newId,
  type ProviderServiceState,
} from "@fedora/domain";
import { EndpointDenied, validateEndpointUrl } from "@fedora/netguard";
import { isCanonicalSignature, serviceVersionHash } from "@fedora/qday";
import {
  type CategoryDefinition,
  type ProfileVersionDocument,
  type RiskTier,
  type ServiceManifestV2,
  serviceManifestV2Issues,
} from "@fedora/schemas";
import type { FastifyInstance } from "fastify";
import { type Hex, keccak256, recoverMessageAddress, toBytes } from "viem";
import type { AppContext } from "../app.ts";
import { audit, outbox } from "../audit.ts";
import { requirePrincipal, requireTenant } from "../auth.ts";
import { unknownCategory } from "../catalog-registry.ts";
import type { Db } from "../db.ts";
import {
  decodeCursor,
  encodeCursor,
  errorsV2,
  idParam,
  paginationQuery,
  refV2,
  signature65,
} from "../schemas.ts";

const RISK_ORDER: Record<RiskTier, number> = { low: 0, supervised: 1, restricted: 2 };
const DATA_ORDER = { public: 0, internal: 1, confidential: 2, restricted: 3 } as const;
type DataClass = keyof typeof DATA_ORDER;
const PUBLISHED_STATES = new Set(["ACTIVE", "SUSPENDED", "EXPIRED", "RETIRED"]);

interface CategoryRow {
  category_id: string;
  definition: CategoryDefinition;
  category_hash: string;
  status: CatalogStatusValue;
  status_evidence: string | null;
  updated_at: Date;
}

interface ProfileRow {
  id: string;
  profile_id: string;
  version: string;
  document: ProfileVersionDocument;
  profile_version_hash: string;
  status: CatalogStatusValue;
  status_evidence: string | null;
}

export interface VersionRow {
  id: string;
  org_id: string;
  service_id: string;
  version: string;
  status: ProviderServiceState;
  schema_version: "1.0" | "2.0";
  category_id: string;
  category_source: "manifest" | "v1_backfill";
  manifest: Record<string, unknown>;
  service_version_hash: string;
  payout_address: string;
  price_base_units: string;
  risk_tier: RiskTier | null;
  runtime_tier: string | null;
  visibility: string;
  provider_id: string;
  display_name: string;
  first_party: boolean;
  category_status: CatalogStatusValue;
  qualification_id: string | null;
  qualification_expires_at: Date | null;
  profiles: {
    id: string;
    version: string | null;
    hash: string | null;
    status: CatalogStatusValue | null;
  }[];
  capabilities: string[];
}

const categoryView = (c: CategoryRow, serviceVersions?: number) => ({
  categoryId: c.category_id,
  displayName: c.definition.displayName,
  description: c.definition.description,
  status: c.status,
  hireable: isHireableStatus(c.status),
  statusEvidence: c.status_evidence,
  allowedRiskTiers: c.definition.allowedRiskTiers,
  capabilities: c.definition.capabilities,
  defaultProfileId: c.definition.defaultProfileId,
  categoryHash: c.category_hash,
  ...(serviceVersions === undefined ? {} : { hireableServiceVersions: serviceVersions }),
});

const profileView = (p: ProfileRow) => ({
  id: p.id,
  profileId: p.profile_id,
  version: p.version,
  profileVersionHash: p.profile_version_hash,
  status: p.status,
  hireable: isHireableStatus(p.status),
  statusEvidence: p.status_evidence,
  document: p.document,
});

/**
 * Why a service version cannot take new work, or null when it can (PRD v2 M-02: a planned category or an
 * unproven profile is never hireable, whatever the provider's own state).
 */
export function notHireableReason(v: VersionRow, now: number): string | null {
  if (!isHireableStatus(v.category_status)) return `category is ${v.category_status}`;
  if (v.status !== "ACTIVE") return `service version is ${v.status}`;
  if (!v.qualification_expires_at || v.qualification_expires_at.getTime() / 1000 <= now)
    return "no unexpired qualification";
  for (const p of v.profiles) {
    // A v1 backfill row names the profile family only; its category status carries the evidence.
    if (p.version !== null && (p.status === null || !isHireableStatus(p.status)))
      return `profile ${p.id}@${p.version} is ${p.status ?? "unregistered"}`;
  }
  return null;
}

function maxDataClass(v: VersionRow): DataClass {
  const m = v.manifest as {
    dataClassMax?: DataClass;
    dataPolicy?: { maxClass: DataClass };
  };
  return m.dataPolicy?.maxClass ?? m.dataClassMax ?? "public";
}

const versionView = (v: VersionRow, now: number) => {
  const reason = notHireableReason(v, now);
  return {
    serviceVersionId: v.id,
    serviceId: v.service_id,
    version: v.version,
    schemaVersion: v.schema_version,
    status: v.status,
    categoryId: v.category_id,
    categorySource: v.category_source,
    categoryStatus: v.category_status,
    capabilities: v.capabilities,
    profiles: v.profiles.map((p) => ({ id: p.id, version: p.version, hash: p.hash })),
    serviceVersionHash: v.service_version_hash,
    provider: { id: v.provider_id, name: v.display_name, firstParty: v.first_party },
    priceBaseUnits: v.price_base_units,
    payoutAddress: v.payout_address,
    riskTier: v.risk_tier,
    runtimeTier: v.runtime_tier ?? (v.manifest.runtimeTier as string | undefined) ?? null,
    dataClassMax: maxDataClass(v),
    qualification: v.qualification_id
      ? { id: v.qualification_id, expiresAt: v.qualification_expires_at?.toISOString() ?? null }
      : null,
    hireable: reason === null,
    ...(reason ? { notHireableReason: reason } : {}),
  };
};

/**
 * Who is looking (Step 13, private catalogs): the organizations a principal belongs to, or "all" for the
 * platform organization (qualification and operations). A private service is visible only to its own
 * provider and to tenants with an unrevoked access grant; to anyone else it does not exist (E-01).
 */
export type Viewer = readonly string[] | "all";

export async function viewerOf(db: Db, p: { id: string; orgId: string | null }): Promise<Viewer> {
  const rows = await db<{ org_id: string; kind: string }[]>`
    SELECT o.id AS org_id, o.kind FROM organizations o
     WHERE o.id = ${p.orgId ?? ""}
        OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = o.id AND m.principal_id = ${p.id})`;
  if (rows.some((r) => r.kind === "platform")) return "all";
  return rows.map((r) => r.org_id);
}

export async function loadVersions(
  db: Db,
  filter: {
    id?: string;
    categoryId?: string;
    activeOnly?: boolean;
    orgId?: string;
    viewer: Viewer;
  },
): Promise<VersionRow[]> {
  const visible =
    filter.viewer === "all"
      ? db``
      : db`AND (s.visibility = 'public' OR s.org_id = ANY(${filter.viewer as string[]})
                OR EXISTS (SELECT 1 FROM service_access a WHERE a.service_id = s.id
                             AND a.org_id = ANY(${filter.viewer as string[]}) AND a.revoked_at IS NULL))`;
  return db<VersionRow[]>`
    SELECT sv.id, sv.org_id, sv.service_id, sv.version, sv.status, sv.schema_version, sv.category_id,
           sv.category_source, sv.manifest, sv.service_version_hash, sv.payout_address,
           sv.price_base_units::text, sv.risk_tier, sv.runtime_tier, s.visibility,
           p.id AS provider_id, p.display_name, p.first_party, c.status AS category_status,
           q.id AS qualification_id, q.expires_at AS qualification_expires_at,
           COALESCE((SELECT json_agg(json_build_object('id', svp.profile_id, 'version', svp.profile_version,
                                                       'hash', svp.profile_version_hash, 'status', pv.status)
                                     ORDER BY svp.profile_id)
                       FROM service_version_profiles svp
                       LEFT JOIN profile_versions pv
                              ON pv.profile_id = svp.profile_id AND pv.version = svp.profile_version
                      WHERE svp.service_version_id = sv.id), '[]'::json) AS profiles,
           COALESCE((SELECT array_agg(capability_id ORDER BY capability_id) FROM service_version_capabilities
                      WHERE service_version_id = sv.id), '{}') AS capabilities
      FROM service_versions sv
      JOIN services s ON s.id = sv.service_id
      JOIN providers p ON p.id = s.provider_id
      JOIN categories c ON c.category_id = sv.category_id
      LEFT JOIN LATERAL (
        SELECT id, expires_at FROM qualifications
         WHERE service_version_id = sv.id AND status = 'QUALIFIED'
         ORDER BY expires_at DESC LIMIT 1) q ON true
     WHERE true
       ${filter.id ? db`AND sv.id = ${filter.id}` : db``}
       ${filter.categoryId ? db`AND sv.category_id = ${filter.categoryId}` : db``}
       ${filter.activeOnly ? db`AND sv.status = 'ACTIVE'` : db``}
       ${filter.orgId ? db`AND sv.org_id = ${filter.orgId}` : db``}
       ${visible}
     ORDER BY sv.price_base_units ASC, sv.id ASC`;
}

async function categoryOr404(db: Db, categoryId: string): Promise<CategoryRow> {
  const [c] = await db<CategoryRow[]>`
    SELECT category_id, definition, category_hash, status, status_evidence, updated_at
      FROM categories WHERE category_id = ${categoryId}`;
  if (!c) throw unknownCategory(categoryId);
  return c;
}

/**
 * Registry v2 (PRD v2 §7, REG-01): categories, profile versions and category-neutral service versions.
 * Categories and profiles are reviewed code synchronized at deploy time; only their status changes here,
 * one evidenced step at a time, by the platform. Providers register services in any registered category;
 * a service is hireable only when its category, its profile versions and its own qualification allow it.
 */
export async function registryV2Routes(app: FastifyInstance, ctx: AppContext) {
  const { sql, config } = ctx;

  app.get(
    "/categories",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "Registered categories with their evidenced status and hireable service count",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { status: refV2.catalogStatus, hireable: { type: "boolean" } },
        },
        response: errorsV2(400, 401),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const q = req.query as { status?: CatalogStatusValue; hireable?: boolean };
      const cats = await sql<CategoryRow[]>`
        SELECT category_id, definition, category_hash, status, status_evidence, updated_at
          FROM categories ORDER BY category_id`;
      const versions = await loadVersions(sql, {
        activeOnly: true,
        viewer: await viewerOf(sql, p),
      });
      const now = ctx.now();
      const counts = new Map<string, number>();
      for (const v of versions) {
        if (notHireableReason(v, now) === null)
          counts.set(v.category_id, (counts.get(v.category_id) ?? 0) + 1);
      }
      return {
        data: cats
          .filter((c) => (q.status ? c.status === q.status : true))
          .filter((c) =>
            q.hireable === undefined ? true : isHireableStatus(c.status) === q.hireable,
          )
          .map((c) => categoryView(c, counts.get(c.category_id) ?? 0)),
      };
    },
  );

  app.get(
    "/categories/:categoryId",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "One category, its status history and its profile versions",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["categoryId"],
          properties: { categoryId: refV2.categoryId },
        },
        response: errorsV2(401, 422),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const { categoryId } = req.params as { categoryId: string };
      const c = await categoryOr404(sql, categoryId);
      const history = await sql<
        {
          from_status: string | null;
          to_status: string;
          evidence: string | null;
          actor_id: string | null;
          created_at: Date;
        }[]
      >`SELECT from_status, to_status, evidence, actor_id, created_at FROM catalog_status_events
         WHERE subject_kind = 'category' AND subject_id = ${categoryId} ORDER BY id`;
      const profiles = await sql<ProfileRow[]>`
        SELECT pv.id, pv.profile_id, pv.version, pv.document, pv.profile_version_hash, pv.status, pv.status_evidence
          FROM profile_versions pv JOIN profile_version_categories pc ON pc.profile_version_id = pv.id
         WHERE pc.category_id = ${categoryId}
         ORDER BY pv.profile_id, pv.version_major, pv.version_minor, pv.version_patch`;
      const now = ctx.now();
      const versions = await loadVersions(sql, {
        categoryId,
        activeOnly: true,
        viewer: await viewerOf(sql, p),
      });
      return {
        ...categoryView(c, versions.filter((v) => notHireableReason(v, now) === null).length),
        definition: c.definition,
        statusHistory: history.map((h) => ({
          from: h.from_status,
          to: h.to_status,
          evidence: h.evidence,
          actor: h.actor_id ?? "catalog-sync",
          at: h.created_at.toISOString(),
        })),
        profiles: profiles.map((p) => ({
          profileId: p.profile_id,
          version: p.version,
          profileVersionHash: p.profile_version_hash,
          status: p.status,
        })),
      };
    },
  );

  const statusBody = {
    type: "object",
    additionalProperties: false,
    required: ["status"],
    properties: {
      status: refV2.catalogStatus,
      evidence: {
        type: "string",
        minLength: 1,
        maxLength: 2000,
        description:
          "Test run, release-evidence file or transaction that justifies the new status.",
      },
    },
  } as const;

  /** One evidenced status step (PRD v2 §28). Only the platform moves a status; the move is audited. */
  async function moveStatus(
    db: Db,
    kind: "category" | "profile_version",
    subjectId: string,
    from: CatalogStatusValue,
    to: CatalogStatusValue,
    evidence: string | undefined,
    actor: { orgId: string; principalId: string },
    correlationId: string,
  ) {
    const why = catalogTransitionError(from, to, evidence);
    if (why) throw new FedoraError("STATE_CONFLICT", why, { status: from });
    const table = kind === "category" ? db`categories` : db`profile_versions`;
    const key = kind === "category" ? db`category_id` : db`id`;
    const rows = await db`UPDATE ${table} SET status = ${to}, status_evidence = ${evidence ?? null},
                                 row_version = row_version + 1, updated_at = now()
                           WHERE ${key} = ${subjectId} AND status = ${from} RETURNING 1`;
    if (rows.length === 0) throw new FedoraError("STATE_CONFLICT", "status changed concurrently");
    await db`INSERT INTO catalog_status_events (subject_kind, subject_id, from_status, to_status, evidence, actor_id)
             VALUES (${kind}, ${subjectId}, ${from}, ${to}, ${evidence ?? null}, ${actor.principalId})`;
    await audit(db, {
      orgId: actor.orgId,
      actorId: actor.principalId,
      action: `${kind}.status_changed`,
      decision: "ALLOW",
      subject: subjectId,
      correlationId,
      metadata: { from, to, evidence: evidence ?? null },
    });
  }

  app.post(
    "/categories/:categoryId/status",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "Move a category one evidenced status step (platform only)",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["categoryId"],
          properties: { categoryId: refV2.categoryId },
        },
        body: statusBody,
        response: errorsV2(400, 401, 403, 409, 422),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "catalog:write", "platform");
      const { categoryId } = req.params as { categoryId: string };
      const body = req.body as { status: CatalogStatusValue; evidence?: string };
      await sql.begin(async (tx) => {
        const [c] = await tx<{ status: CatalogStatusValue }[]>`
          SELECT status FROM categories WHERE category_id = ${categoryId} FOR UPDATE`;
        if (!c) throw unknownCategory(categoryId);
        await moveStatus(
          tx,
          "category",
          categoryId,
          c.status,
          body.status,
          body.evidence,
          t,
          req.id,
        );
      });
      return categoryView(await categoryOr404(sql, categoryId));
    },
  );

  app.get(
    "/profiles",
    {
      schema: {
        tags: ["registry-v2"],
        summary:
          "Registered evaluation profile versions (immutable; identified by id, version and hash)",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { categoryId: refV2.categoryId, profileId: refV2.profileId },
        },
        response: errorsV2(400, 401, 422),
      },
    },
    async (req) => {
      requirePrincipal(req);
      const q = req.query as { categoryId?: string; profileId?: string };
      if (q.categoryId) await categoryOr404(sql, q.categoryId);
      const rows = await sql<ProfileRow[]>`
        SELECT DISTINCT pv.id, pv.profile_id, pv.version, pv.document, pv.profile_version_hash, pv.status,
               pv.status_evidence, pv.version_major, pv.version_minor, pv.version_patch
          FROM profile_versions pv JOIN profile_version_categories pc ON pc.profile_version_id = pv.id
         WHERE true
           ${q.categoryId ? sql`AND pc.category_id = ${q.categoryId}` : sql``}
           ${q.profileId ? sql`AND pv.profile_id = ${q.profileId}` : sql``}
         ORDER BY pv.profile_id, pv.version_major, pv.version_minor, pv.version_patch`;
      return { data: rows.map(profileView) };
    },
  );

  const profileParams = {
    type: "object",
    additionalProperties: false,
    required: ["profileId", "version"],
    properties: { profileId: refV2.profileId, version: refV2.semver },
  } as const;

  const profileOr404 = async (db: Db, profileId: string, version: string, lock = false) => {
    const [p] = await db<ProfileRow[]>`
      SELECT id, profile_id, version, document, profile_version_hash, status, status_evidence
        FROM profile_versions WHERE profile_id = ${profileId} AND version = ${version}
        ${lock ? db`FOR UPDATE` : db``}`;
    if (!p)
      throw new FedoraError(
        "PROFILE_NOT_ENABLED",
        `profile ${profileId}@${version} is not registered`,
        {
          profileId,
          version,
        },
      );
    return p;
  };

  app.get(
    "/profiles/:profileId/versions/:version",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "One profile version: its document (schemas, assurance modes, limits) and status",
        params: profileParams,
        response: errorsV2(401, 422),
      },
    },
    async (req) => {
      requirePrincipal(req);
      const { profileId, version } = req.params as { profileId: string; version: string };
      return profileView(await profileOr404(sql, profileId, version));
    },
  );

  app.post(
    "/profiles/:profileId/versions/:version/status",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "Move a profile version one evidenced status step (platform only)",
        params: profileParams,
        body: statusBody,
        response: errorsV2(400, 401, 403, 409, 422),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "catalog:write", "platform");
      const { profileId, version } = req.params as { profileId: string; version: string };
      const body = req.body as { status: CatalogStatusValue; evidence?: string };
      await sql.begin(async (tx) => {
        const p = await profileOr404(tx, profileId, version, true);
        await moveStatus(
          tx,
          "profile_version",
          p.id,
          p.status,
          body.status,
          body.evidence,
          t,
          req.id,
        );
      });
      return profileView(await profileOr404(sql, profileId, version));
    },
  );

  app.get(
    "/provider/services",
    {
      schema: {
        tags: ["registry-v2"],
        summary:
          "The provider organization's own services and every version, whatever its status, newest first",
        description:
          "Unlike GET /services this includes drafts, versions being qualified, suspended, expired and retired " +
          "ones, each with hireable and notHireableReason, so a provider sees why a version is not on sale.",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { ...paginationQuery, categoryId: refV2.categoryId },
        },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "registry:read", "provider");
      const q = req.query as { cursor?: string; limit: number; categoryId?: string };
      const before = decodeCursor(q.cursor);
      const rows = await sql<
        {
          id: string;
          slug: string;
          category_id: string | null;
          visibility: string;
          created_at: Date;
        }[]
      >`SELECT id, slug, category_id, visibility, created_at FROM services
         WHERE org_id = ${t.orgId} ${q.categoryId ? sql`AND category_id = ${q.categoryId}` : sql``}
               ${before ? sql`AND id < ${before}` : sql``}
         ORDER BY id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      const ids = new Set(page.map((r) => r.id));
      const versions = (await loadVersions(sql, { orgId: t.orgId, viewer: [t.orgId] })).filter(
        (v) => ids.has(v.service_id),
      );
      const now = ctx.now();
      return {
        data: page.map((r) => ({
          serviceId: r.id,
          slug: r.slug,
          categoryId: r.category_id,
          visibility: r.visibility,
          createdAt: r.created_at.toISOString(),
          versions: versions
            .filter((v) => v.service_id === r.id)
            .sort((a, b) => (a.id < b.id ? 1 : -1))
            .map((v) => versionView(v, now)),
        })),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.post(
    "/services",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "Create a service in a registered category; versions are published under it",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["slug", "categoryId"],
          properties: {
            slug: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" },
            categoryId: refV2.categoryId,
            visibility: {
              enum: ["public", "private"],
              description:
                "private: visible only to this provider and to tenants granted access (Step 13); never listed, " +
                "quoted or readable by anyone else.",
            },
          },
        },
        response: errorsV2(400, 401, 403, 404, 409, 422),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const {
        slug,
        categoryId,
        visibility = "public",
      } = req.body as { slug: string; categoryId: string; visibility?: "public" | "private" };
      const c = await categoryOr404(sql, categoryId);
      if (c.status === "suspended")
        throw new FedoraError("STATE_CONFLICT", `category ${categoryId} is suspended`);
      const [provider] = await sql<
        { id: string }[]
      >`SELECT id FROM providers WHERE org_id = ${t.orgId}`;
      if (!provider) throw new FedoraError("NOT_FOUND", "provider not found");
      const id = newId("svc");
      // services.capability keeps its v1 meaning; a v2 service records its category instead.
      const rows =
        await sql`INSERT INTO services (id, org_id, provider_id, slug, capability, category_id, visibility)
                             VALUES (${id}, ${t.orgId}, ${provider.id}, ${slug}, ${categoryId}, ${categoryId}, ${visibility})
                             ON CONFLICT (provider_id, slug) DO NOTHING RETURNING id`;
      if (rows.length === 0)
        throw new FedoraError("STATE_CONFLICT", "a service with this slug exists");
      return reply.code(201).send({
        id,
        providerId: provider.id,
        slug,
        categoryId,
        visibility,
        categoryStatus: c.status,
        ...(isHireableStatus(c.status)
          ? {}
          : { note: `category is ${c.status}: versions can be registered but are not hireable` }),
      });
    },
  );

  app.post(
    "/services/:id/versions",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "Publish an immutable, signed v2 manifest version",
        description:
          "signature = EIP-191 personal_sign by manifest.payoutAddress over the 32 raw bytes of " +
          "serviceVersionHash = keccak256(JCS(manifest)). Every profile must be registered with the exact " +
          "hash, enabled for the category, allow the risk and runtime tiers, and declare the manifest's " +
          "input and output schemas. Versions must increase (semver).",
        params: idParam("svc"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["manifest", "signature"],
          properties: { manifest: refV2.manifest, signature: signature65 },
        },
        response: errorsV2(400, 401, 403, 404, 409, 422),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id } = req.params as { id: string };
      const { manifest, signature } = req.body as { manifest: ServiceManifestV2; signature: Hex };
      const [svc] = await sql<
        {
          provider_id: string;
          category_id: string | null;
          capability: string;
          visibility: string;
        }[]
      >`SELECT provider_id, category_id, capability, visibility FROM services WHERE id = ${id} AND org_id = ${t.orgId}`;
      if (!svc) throw new FedoraError("NOT_FOUND", "service not found");
      // A v2 service records its category as its capability (POST /v2/services). A v1 service keeps its v1
      // capability even after the backfill links it to a category, and takes v1 manifests on /v1 only.
      if (svc.category_id === null || svc.capability !== svc.category_id)
        throw new FedoraError(
          "VALIDATION_FAILED",
          "this is a v1 service: publish v1 manifests on /v1",
        );
      if (svc.category_id !== manifest.categoryId)
        throw new FedoraError(
          "VALIDATION_FAILED",
          "manifest categoryId must equal the service category",
          {
            issues: [{ path: "/manifest/categoryId", message: `expected ${svc.category_id}` }],
          },
        );
      const category = await categoryOr404(sql, manifest.categoryId);
      if (category.status === "suspended")
        throw new FedoraError("STATE_CONFLICT", `category ${category.category_id} is suspended`);

      const issues = serviceManifestV2Issues(manifest).map((i) => ({
        path: `/manifest${i.path}`,
        message: i.message,
      }));
      const add = (path: string, message: string) =>
        issues.push({ path: `/manifest${path}`, message });
      if (manifest.serviceId !== id) add("/serviceId", "must equal the service ID");
      if (manifest.providerId !== svc.provider_id)
        add("/providerId", "must equal your provider ID");
      if (manifest.pricing.token.toLowerCase() !== config.token.toLowerCase())
        add("/pricing/token", `must be the settlement token ${config.token}`);
      if (!category.definition.allowedRiskTiers.includes(manifest.riskTier))
        add("/riskTier", `category allows ${category.definition.allowedRiskTiers.join(", ")}`);
      const known = new Set(category.definition.capabilities.map((c) => c.capabilityId));
      manifest.capabilities.forEach((cap, i) => {
        if (!known.has(cap))
          add(`/capabilities/${i}`, `not a capability of ${category.category_id}`);
      });
      if (manifest.runtime.endpoint) {
        try {
          validateEndpointUrl(manifest.runtime.endpoint, {
            allowedHosts: config.providerAllowedHosts,
          });
        } catch (e) {
          if (e instanceof EndpointDenied)
            add("/runtime/endpoint", `endpoint not allowed: ${e.reason}`);
          else throw e;
        }
      }
      if (issues.length > 0)
        throw new FedoraError("VALIDATION_FAILED", "manifest does not fit this service", {
          issues,
        });

      // Profiles: exact registered versions, enabled for this category, risk and runtime (G-03).
      const profiles: ProfileRow[] = [];
      for (const ref of manifest.profiles) {
        const p = await profileOr404(sql, ref.id, ref.version);
        const refuse = (why: string) =>
          new FedoraError("PROFILE_NOT_ENABLED", `profile ${ref.id}@${ref.version}: ${why}`, {
            profile: ref,
          });
        if (p.profile_version_hash !== ref.hash.toLowerCase())
          throw refuse(`hash does not match the registered ${p.profile_version_hash}`);
        if (p.status === "suspended") throw refuse("suspended");
        if (!p.document.categoryIds.includes(manifest.categoryId))
          throw refuse(`not enabled for ${manifest.categoryId}`);
        if (RISK_ORDER[manifest.riskTier] > RISK_ORDER[p.document.maxRisk])
          throw refuse(`allows risk up to ${p.document.maxRisk}`);
        if (!p.document.supportedRuntimes.includes(manifest.runtime.tier))
          throw refuse(`does not support the ${manifest.runtime.tier} runtime`);
        profiles.push(p);
      }
      // A private runtime is a customer gateway: it exists only as a private-catalog service, granted to
      // named tenants. Declaring "private" on a public service would skip endpoint verification and could
      // pass a tenant's private-only runtime policy (security review, Step 14).
      if (manifest.runtime.tier === "private" && svc.visibility !== "private")
        throw new FedoraError("VALIDATION_FAILED", "a private runtime needs a private service", {
          issues: [
            {
              path: "/manifest/runtime/tier",
              message: "private runtimes are private-catalog only",
            },
          ],
        });
      if (
        !profiles.some(
          (p) =>
            p.document.schemas.input === manifest.inputSchemaRef &&
            p.document.schemas.output === manifest.outputSchemaRef,
        )
      ) {
        throw new FedoraError(
          "VALIDATION_FAILED",
          "manifest schemas do not match any of its profiles",
          {
            issues: [
              { path: "/manifest/inputSchemaRef", message: "must equal a profile's input schema" },
              {
                path: "/manifest/outputSchemaRef",
                message: "must equal the same profile's output schema",
              },
            ],
          },
        );
      }

      const hash = serviceVersionHash(manifest);
      if (!isCanonicalSignature(signature))
        throw new FedoraError("VALIDATION_FAILED", "non-canonical signature");
      const signer = await recoverMessageAddress({ message: { raw: hash }, signature });
      if (signer.toLowerCase() !== manifest.payoutAddress.toLowerCase())
        throw new FedoraError("VALIDATION_FAILED", "signature is not from the payout address");

      const [major, minor, patch] = manifest.version.split(".").map(Number) as [
        number,
        number,
        number,
      ];
      const versionId = newId("sv");
      const endpoint = manifest.runtime.endpoint ?? null;
      const status = await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
        const [latest] = await tx<
          { version: string; version_major: number; version_minor: number; version_patch: number }[]
        >`
          SELECT version, version_major, version_minor, version_patch FROM service_versions
           WHERE service_id = ${id} ORDER BY version_major DESC, version_minor DESC, version_patch DESC LIMIT 1`;
        if (latest) {
          const newer =
            major !== latest.version_major
              ? major > latest.version_major
              : minor !== latest.version_minor
                ? minor > latest.version_minor
                : patch > latest.version_patch;
          if (!newer)
            throw new FedoraError(
              "STATE_CONFLICT",
              `version must be greater than ${latest.version}`,
              {
                latest: latest.version,
              },
            );
        }
        let initial: ProviderServiceState = "DRAFT";
        // A private runtime (a customer gateway, Step 14) polls outward and has no endpoint to prove; its
        // receipts are bound to the gateway key named in each agreement. It is ready to qualify at once.
        if (!endpoint && manifest.runtime.tier === "private") initial = "ENDPOINT_VERIFIED";
        if (endpoint) {
          const [verified] = await tx`SELECT 1 FROM endpoint_challenges
                                       WHERE provider_id = ${svc.provider_id} AND origin = ${new URL(endpoint).origin}
                                         AND verified_at IS NOT NULL`;
          if (verified) initial = "ENDPOINT_VERIFIED";
        }
        const inserted = await tx`
          INSERT INTO service_versions (id, org_id, service_id, version, version_major, version_minor, version_patch,
                                        manifest, manifest_jcs, service_version_hash, manifest_signature,
                                        payout_address, price_base_units, endpoint, status, schema_version,
                                        category_id, category_source, risk_tier, runtime_tier)
          VALUES (${versionId}, ${t.orgId}, ${id}, ${manifest.version}, ${major}, ${minor}, ${patch},
                  ${tx.json(manifest as never)}, ${canonicalize(manifest)}, ${hash}, ${signature.toLowerCase()},
                  ${manifest.payoutAddress.toLowerCase()}, ${manifest.pricing.baseUnits}, ${endpoint}, ${initial},
                  '2.0', ${manifest.categoryId}, 'manifest', ${manifest.riskTier}, ${manifest.runtime.tier})
          ON CONFLICT (service_version_hash) DO NOTHING RETURNING id`;
        if (inserted.length === 0)
          throw new FedoraError("STATE_CONFLICT", "this exact manifest is already registered");
        for (const p of manifest.profiles) {
          await tx`INSERT INTO service_version_profiles (service_version_id, profile_id, profile_version, profile_version_hash)
                   VALUES (${versionId}, ${p.id}, ${p.version}, ${p.hash.toLowerCase()})`;
        }
        for (const cap of manifest.capabilities) {
          await tx`INSERT INTO service_version_capabilities (service_version_id, category_id, capability_id)
                   VALUES (${versionId}, ${manifest.categoryId}, ${cap})`;
        }
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "service_version.created",
          decision: "ALLOW",
          subject: versionId,
          correlationId: req.id,
          metadata: {
            serviceVersionHash: hash,
            version: manifest.version,
            status: initial,
            schemaVersion: "2.0",
            categoryId: manifest.categoryId,
          },
        });
        return initial;
      });
      return reply.code(201).send({
        id: versionId,
        serviceId: id,
        version: manifest.version,
        serviceVersionHash: hash,
        categoryId: manifest.categoryId,
        status,
        hireable: false,
        ...(status === "DRAFT" && endpoint
          ? {
              next: `prove ${new URL(endpoint).origin} with POST /v1/providers/${svc.provider_id}/challenge`,
            }
          : {}),
      });
    },
  );

  app.get(
    "/services",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "Hireable service versions in any category, filtered, cheapest first",
        description:
          "Only versions whose category and profile versions are tested and whose own qualification is " +
          "unexpired are listed (PRD v2 M-02). An unknown category is an error, never an empty success.",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            categoryId: refV2.categoryId,
            capability: refV2.capabilityId,
            profileId: refV2.profileId,
            dataClass: { enum: ["public", "internal", "confidential", "restricted"] },
            ...paginationQuery,
          },
        },
        response: errorsV2(400, 401, 422),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const q = req.query as {
        categoryId?: string;
        capability?: string;
        profileId?: string;
        dataClass?: DataClass;
        cursor?: string;
        limit: number;
      };
      const category = q.categoryId ? await categoryOr404(sql, q.categoryId) : null;
      const now = ctx.now();
      const all = await loadVersions(sql, {
        activeOnly: true,
        viewer: await viewerOf(sql, p),
        ...(q.categoryId ? { categoryId: q.categoryId } : {}),
      });
      const eligible = all.filter(
        (v) =>
          notHireableReason(v, now) === null &&
          (!q.capability || v.capabilities.includes(q.capability)) &&
          (!q.profileId || v.profiles.some((p) => p.id === q.profileId)) &&
          (!q.dataClass || DATA_ORDER[maxDataClass(v)] >= DATA_ORDER[q.dataClass]),
      );
      const offset = Number(decodeCursor(q.cursor) ?? "0");
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new FedoraError("VALIDATION_FAILED", "bad cursor");
      const page = eligible.slice(offset, offset + q.limit);
      return {
        data: page.map((v) => versionView(v, now)),
        nextCursor:
          offset + q.limit < eligible.length ? encodeCursor(String(offset + q.limit)) : null,
        ...(category
          ? {
              category: {
                categoryId: category.category_id,
                status: category.status,
                hireable: isHireableStatus(category.status),
              },
            }
          : {}),
      };
    },
  );

  app.get(
    "/service-versions/:id",
    {
      schema: {
        tags: ["registry-v2"],
        summary:
          "Read any categorized service version (v1 backfilled or v2), with why it is or is not hireable",
        params: idParam("sv"),
        response: errorsV2(401, 404),
      },
    },
    async (req) => {
      const p = requirePrincipal(req);
      const { id } = req.params as { id: string };
      // A private version is NOT_FOUND to anyone not allowed to see it: no existence oracle (E-01).
      const [v] = await loadVersions(sql, { id, viewer: await viewerOf(sql, p) });
      if (!v) throw new FedoraError("NOT_FOUND", "service version not found");
      if (!PUBLISHED_STATES.has(v.status)) {
        const [allowed] = await sql`
          SELECT 1 FROM organizations o
           WHERE (o.id = ${v.org_id} OR o.kind = 'platform')
             AND (o.id = ${p.orgId ?? ""}
                  OR EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = o.id AND m.principal_id = ${p.id}))`;
        if (!allowed) throw new FedoraError("NOT_FOUND", "service version not found");
      }
      return { ...versionView(v, ctx.now()), manifest: v.manifest };
    },
  );

  // ---------------------------------------------------------------- generic qualification (TR-01)

  type OwnVersion = {
    id: string;
    status: ProviderServiceState;
    row_version: number;
    endpoint: string | null;
  };

  /** A v2 service version owned by the caller's org, locked for update. */
  const ownV2Version = async (db: Db, orgId: string, id: string): Promise<OwnVersion> => {
    const [v] = await db<OwnVersion[]>`
      SELECT id, status, row_version, endpoint FROM service_versions
       WHERE id = ${id} AND org_id = ${orgId} AND schema_version = '2.0' FOR UPDATE`;
    if (!v) throw new FedoraError("NOT_FOUND", "service version not found");
    return v;
  };

  const transition = async (db: Db, v: OwnVersion, to: ProviderServiceState, extra = db``) => {
    if (!canTransitionProvider(v.status, to))
      throw new FedoraError("STATE_CONFLICT", `cannot move from ${v.status} to ${to}`, {
        status: v.status,
      });
    const rows =
      await db`UPDATE service_versions SET status = ${to}, row_version = row_version + 1 ${extra}
                           WHERE id = ${v.id} AND row_version = ${v.row_version} RETURNING id`;
    if (rows.length === 0)
      throw new FedoraError("STATE_CONFLICT", "service version changed concurrently");
  };

  app.post(
    "/service-versions/:id/qualifications",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "Request qualification of a v2 version against its profile version's gold set",
        params: idParam("sv"),
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { profileId: refV2.profileId },
        },
        response: errorsV2(400, 401, 403, 404, 409, 422, 501),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id } = req.params as { id: string };
      const body = req.query as { profileId?: string };
      const qualificationId = newId("qual");
      const result = await sql.begin(async (tx) => {
        const v = await ownV2Version(tx, t.orgId, id);
        // A private runtime (a customer gateway, Step 14) is outbound-only by design: it has no endpoint,
        // and its qualification result is recorded by the platform runner like any other.
        const [rt] = await tx<{ runtime_tier: string | null }[]>`
          SELECT runtime_tier FROM service_versions WHERE id = ${id}`;
        if (!v.endpoint && rt?.runtime_tier !== "private")
          throw new FedoraError(
            "UNSUPPORTED_FEATURE",
            "qualifying a version without a provider endpoint needs the managed runtime, which is not built yet",
          );
        const pinned = await tx<
          { profile_id: string; profile_version: string; profile_version_hash: string }[]
        >`
          SELECT profile_id, profile_version, profile_version_hash FROM service_version_profiles
           WHERE service_version_id = ${id} ORDER BY profile_id`;
        const p = body.profileId ? pinned.find((x) => x.profile_id === body.profileId) : pinned[0];
        if (!p || (!body.profileId && pinned.length > 1))
          throw new FedoraError("VALIDATION_FAILED", "name one of this version's profiles", {
            profiles: pinned.map((x) => x.profile_id),
          });
        const [doc] = await tx<{ document: ProfileVersionDocument; status: CatalogStatusValue }[]>`
          SELECT document, status FROM profile_versions WHERE profile_id = ${p.profile_id} AND version = ${p.profile_version}`;
        if (!doc || doc.status === "suspended")
          throw new FedoraError(
            "PROFILE_NOT_ENABLED",
            `profile ${p.profile_id}@${p.profile_version} is not enabled`,
          );
        await transition(tx, v, "QUALIFYING");
        const profile = {
          id: p.profile_id,
          version: p.profile_version,
          hash: p.profile_version_hash,
        };
        const label = `${profile.id}@${profile.version}`;
        await tx`INSERT INTO qualifications (id, org_id, service_version_id, profile, status)
                 VALUES (${qualificationId}, ${t.orgId}, ${id}, ${label}, 'QUALIFYING')`;
        const gold = doc.document.qualification;
        await outbox(tx, {
          orgId: t.orgId,
          type: "qualification.requested",
          payload: {
            qualificationId,
            serviceVersionId: id,
            profile,
            goldSetHash: gold.goldSetHash,
          },
          correlationId: req.id,
        });
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "qualification.requested",
          decision: "ALLOW",
          subject: qualificationId,
          correlationId: req.id,
          metadata: { profile: label },
        });
        return { profile, gold };
      });
      reply.header("location", `/v1/qualifications/${qualificationId}`);
      return reply.code(202).send({
        id: qualificationId,
        serviceVersionId: id,
        profile: result.profile,
        goldSetHash: result.gold.goldSetHash,
        required: { minCases: result.gold.minCases, minRepeats: result.gold.minRepeats },
        status: "QUALIFYING",
      });
    },
  );

  app.post(
    "/qualifications/:id/result",
    {
      schema: {
        tags: ["registry-v2"],
        summary: "Record a v2 qualification result (platform qualification runner only)",
        description:
          "The result must name the exact profile version that was qualified and its gold set, with at least " +
          "minCases cases repeated minRepeats times. QUALIFIED requires every trial to be a valid delivery.",
        params: idParam("qual"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["status", "profile", "goldSetHash", "report"],
          properties: {
            status: { enum: ["QUALIFIED", "FAILED"] },
            profile: { $ref: "urn:fedora:schema:common:2#/$defs/profileRef" },
            goldSetHash: { $ref: "urn:fedora:schema:common:1#/$defs/sha256Label" },
            report: {
              type: "object",
              additionalProperties: false,
              required: ["cases", "repeats", "trials", "validDeliveries"],
              properties: {
                cases: { type: "integer", minimum: 1, maximum: 10000 },
                repeats: { type: "integer", minimum: 1, maximum: 100 },
                trials: { type: "integer", minimum: 1 },
                validDeliveries: { type: "integer", minimum: 0 },
                startedAt: { type: "string", format: "date-time" },
                endedAt: { type: "string", format: "date-time" },
              },
            },
          },
        },
        response: errorsV2(400, 401, 403, 404, 409, 422),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "qualifications:record", "platform");
      const { id } = req.params as { id: string };
      const body = req.body as {
        status: "QUALIFIED" | "FAILED";
        profile: { id: string; version: string; hash: string };
        goldSetHash: string;
        report: { cases: number; repeats: number; trials: number; validDeliveries: number };
      };
      const r = body.report;
      const reportHash = keccak256(
        toBytes(canonicalize({ ...body, type: "fedora.qualification-result" })),
      );
      const expiresAt =
        body.status === "QUALIFIED"
          ? new Date((ctx.now() + config.qualificationValiditySeconds) * 1000)
          : null;
      await sql.begin(async (tx) => {
        const [q] = await tx<
          { org_id: string; service_version_id: string; profile: string; status: string }[]
        >`
          SELECT q.org_id, q.service_version_id, q.profile, q.status FROM qualifications q
            JOIN service_versions sv ON sv.id = q.service_version_id AND sv.schema_version = '2.0'
           WHERE q.id = ${id} FOR UPDATE OF q`;
        if (!q) throw new FedoraError("NOT_FOUND", "qualification not found");
        if (q.status !== "QUALIFYING")
          throw new FedoraError("STATE_CONFLICT", `qualification is ${q.status}`);
        const [pinned] = await tx<{ profile_version_hash: string }[]>`
          SELECT profile_version_hash FROM service_version_profiles
           WHERE service_version_id = ${q.service_version_id} AND profile_id = ${body.profile.id}
             AND profile_version = ${body.profile.version}`;
        if (
          q.profile !== `${body.profile.id}@${body.profile.version}` ||
          !pinned ||
          pinned.profile_version_hash !== body.profile.hash.toLowerCase()
        )
          throw new FedoraError(
            "PROFILE_NOT_ENABLED",
            "result is for another profile version than was requested",
          );
        const [doc] = await tx<{ document: ProfileVersionDocument }[]>`
          SELECT document FROM profile_versions WHERE profile_id = ${body.profile.id} AND version = ${body.profile.version}`;
        const gold = doc!.document.qualification;
        const issues: string[] = [];
        if (body.goldSetHash !== gold.goldSetHash)
          issues.push(`goldSetHash must be ${gold.goldSetHash}`);
        if (r.cases < gold.minCases) issues.push(`at least ${gold.minCases} cases`);
        if (r.repeats < gold.minRepeats) issues.push(`at least ${gold.minRepeats} repeats`);
        if (r.trials !== r.cases * r.repeats) issues.push("trials must equal cases × repeats");
        if (r.validDeliveries > r.trials) issues.push("validDeliveries cannot exceed trials");
        if (body.status === "QUALIFIED" && r.validDeliveries !== r.trials)
          issues.push("QUALIFIED requires every trial to be a valid delivery");
        if (issues.length > 0)
          throw new FedoraError("VALIDATION_FAILED", "qualification result refused", { issues });
        await tx`UPDATE qualifications SET status = ${body.status}, suite_hash = ${body.goldSetHash},
                   report = ${tx.json(body as never)}, report_hash = ${reportHash}, recorded_by = ${t.principalId},
                   completed_at = now(), expires_at = ${expiresAt}
                 WHERE id = ${id}`;
        const v = await ownV2Version(tx, q.org_id, q.service_version_id);
        await transition(tx, v, body.status);
        await outbox(tx, {
          orgId: q.org_id,
          type: "qualification.updated",
          payload: {
            qualificationId: id,
            serviceVersionId: q.service_version_id,
            status: body.status,
            reportHash,
          },
          correlationId: req.id,
        });
        await audit(tx, {
          orgId: q.org_id,
          actorId: t.principalId,
          action: "qualification.recorded",
          decision: "INFO",
          subject: id,
          correlationId: req.id,
          metadata: {
            status: body.status,
            profile: q.profile,
            trials: r.trials,
            validDeliveries: r.validDeliveries,
          },
        });
      });
      return { id, status: body.status, reportHash, expiresAt: expiresAt?.toISOString() ?? null };
    },
  );

  app.post(
    "/service-versions/:id/publish",
    {
      schema: {
        tags: ["registry-v2"],
        summary:
          "Publish a QUALIFIED v2 version (it is hireable only if its category and profiles are too)",
        params: idParam("sv"),
        response: errorsV2(401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "registry:write", "provider");
      const { id } = req.params as { id: string };
      await sql.begin(async (tx) => {
        const v = await ownV2Version(tx, t.orgId, id);
        const [q] = await tx`SELECT 1 FROM qualifications
                              WHERE service_version_id = ${id} AND status = 'QUALIFIED' AND expires_at > now()`;
        if (!q)
          throw new FedoraError("STATE_CONFLICT", "no unexpired qualification for this version");
        await transition(tx, v, "ACTIVE", tx`, published_at = now()`);
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "service_version.published",
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
        });
      });
      const [v] = await loadVersions(sql, { id, viewer: [t.orgId] });
      return versionView(v!, ctx.now());
    },
  );
}
