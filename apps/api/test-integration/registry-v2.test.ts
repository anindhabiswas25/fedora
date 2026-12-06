import { randomUUID } from "node:crypto";
import { CATEGORY_CATALOG } from "@fedora/catalog";
import { API_REPLAY_V1 } from "@fedora/category-software-api";
import { isHireableStatus, sha256Label } from "@fedora/domain";
import { profileVersionHash, serviceVersionHash } from "@fedora/qday";
import type {
  CategoryDefinition,
  ProfileVersionDocument,
  ServiceManifest,
  ServiceManifestV2,
} from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import type { Account, Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncRegistry } from "../src/catalog-registry.ts";
import { providerEndpoint, type Stack, startStack } from "./harness.ts";

/** Categories the reviewed catalog seeds as hireable (from their own evidence), sorted. */
const SEEDED_HIREABLE = CATEGORY_CATALOG.filter((e) => isHireableStatus(e.initialStatus))
  .map((e) => e.definition.categoryId)
  .sort();

/**
 * Plan Step 3 exit gate: G-02 (a new non-QA category and provider register with no change to the core or
 * the money layer), G-03 (unknown category or mismatched profile/schema is an explicit rejection that
 * reserves nothing), M-02 (a planned category is never hireable), the software.api backfill of v1
 * services, catalog status from evidence, and registry immutability.
 */

type Res = { status: number; body: any };
let s: Stack;
let endpoint: Awaited<ReturnType<typeof providerEndpoint>>;
const ORIGIN = "https://provider-v2.test";

async function call(
  method: "GET" | "POST",
  url: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (method === "POST") headers["idempotency-key"] = randomUUID();
  const r = await s.app.inject({
    method,
    url,
    headers,
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
}

async function signIn(account: Account): Promise<string> {
  const ch = await call("POST", "/v1/auth/wallet/challenge", {
    body: { address: account.address },
  });
  const signature = await account.signMessage!({ message: ch.body.message });
  const v = await call("POST", "/v1/auth/wallet/verify", {
    body: { challengeId: ch.body.challengeId, signature },
  });
  expect(v.status).toBe(201);
  return v.body.token;
}

/** A test-only category and profile, registered exactly as a reviewed plugin would be (G-02). */
const SCHEMAS = {
  input: { type: "object", required: ["rows"] },
  output: { type: "object", required: ["total"] },
};
const CATEGORY: CategoryDefinition = {
  type: "fedora.category",
  schemaVersion: "2.0",
  categoryId: "testkit.sum",
  displayName: "Test kit: sums",
  description: "A non-QA category that exists only in this integration test.",
  allowedRiskTiers: ["low"],
  capabilities: [{ capabilityId: "sum.rows", description: "Sum rows." }],
  defaultProfileId: "testkit-sum-v1",
  namespaceOwner: "platform",
};
const PROFILE: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "testkit-sum-v1",
  version: "1.0.0",
  categoryIds: ["testkit.sum"],
  description: "Recompute the sum.",
  assuranceModes: ["a0-integrity", "a1-deterministic"],
  maxRisk: "low",
  supportedRuntimes: ["external", "managed"],
  schemas: {
    input: schemaRefOf(SCHEMAS.input),
    acceptance: schemaRefOf({ type: "object" }),
    output: schemaRefOf(SCHEMAS.output),
    evidence: schemaRefOf({ type: "object", required: ["rowsIn"] }),
    subjectOutcome: schemaRefOf({ type: "object", required: ["result"] }),
  },
  requiredArtifacts: ["output.json"],
  allowedOperations: ["compute"],
  qualification: { goldSetHash: sha256Label("testkit-gold-1"), minCases: 3, minRepeats: 1 },
  implementation: { package: "@fedora/category-testkit", codeHash: sha256Label("testkit-code-1") },
};
const PROFILE_REF = {
  id: PROFILE.profileId,
  version: PROFILE.version,
  hash: profileVersionHash(PROFILE),
};

const st = {} as {
  providerToken: string;
  providerId: string;
  operatorToken: string;
  runnerToken: string;
  v1Service: string;
  v1Version: string;
  v2Service: string;
  v2Version: string;
  plannedService: string;
};

function manifestV2(over: Partial<ServiceManifestV2> = {}): ServiceManifestV2 {
  return {
    type: "fedora.service-manifest",
    schemaVersion: "2.0",
    serviceId: st.v2Service,
    version: "1.0.0",
    providerId: st.providerId,
    categoryId: "testkit.sum",
    capabilities: ["sum.rows"],
    profiles: [PROFILE_REF],
    inputSchemaRef: PROFILE.schemas.input,
    outputSchemaRef: PROFILE.schemas.output,
    runtime: { tier: "external", endpoint: `${ORIGIN}/jobs` },
    riskTier: "low",
    pricing: { mode: "fixed_job", token: s.token, baseUnits: "1600000" },
    limits: { maxRuntimeSeconds: 120, maxConcurrency: 2 },
    dataPolicy: { maxClass: "public", retentionDays: 7, trainingAllowed: false },
    payoutAddress: s.accounts.providerP.address,
    modelConfigDeclared: null,
    ...over,
  };
}

const sign = (m: ServiceManifest | ServiceManifestV2): Promise<Hex> =>
  s.accounts.providerP.signMessage!({ message: { raw: serviceVersionHash(m) } });

async function publishV2(serviceId: string, m: ServiceManifestV2) {
  return call("POST", `/v2/services/${serviceId}/versions`, {
    token: st.providerToken,
    body: { manifest: m, signature: await sign(m) },
  });
}

/** Generic qualification through the API (TR-01): request, record a full-marks result, publish. */
async function qualifyAndPublishV2(versionId: string) {
  const q = await call("POST", `/v2/service-versions/${versionId}/qualifications`, {
    token: st.providerToken,
  });
  expect(q.status).toBe(202);
  expect(q.body).toMatchObject({
    profile: PROFILE_REF,
    goldSetHash: PROFILE.qualification.goldSetHash,
  });
  const result = (over: Record<string, unknown> = {}, report: Record<string, number> = {}) =>
    call("POST", `/v2/qualifications/${q.body.id}/result`, {
      token: st.runnerToken,
      body: {
        status: "QUALIFIED",
        profile: PROFILE_REF,
        goldSetHash: PROFILE.qualification.goldSetHash,
        report: { cases: 3, repeats: 1, trials: 3, validDeliveries: 3, ...report },
        ...over,
      },
    });
  // Results that do not match the profile version's gold set and minimums are refused.
  for (const [label, over, report, code] of [
    ["other gold set", { goldSetHash: PROFILE.schemas.input }, {}, "VALIDATION_FAILED"],
    ["too few cases", {}, { cases: 2, trials: 2, validDeliveries: 2 }, "VALIDATION_FAILED"],
    ["inconsistent trials", {}, { trials: 4 }, "VALIDATION_FAILED"],
    ["qualified with a failure", {}, { validDeliveries: 2 }, "VALIDATION_FAILED"],
    [
      "other profile",
      { profile: { ...PROFILE_REF, hash: `0x${"00".repeat(32)}` } },
      {},
      "PROFILE_NOT_ENABLED",
    ],
  ] as const) {
    const r = await result(over, report);
    expect(r.body.code, label).toBe(code);
  }
  const early = await call("POST", `/v2/service-versions/${versionId}/publish`, {
    token: st.providerToken,
  });
  expect(early.status).toBe(409);
  const ok = await result();
  expect(ok.status).toBe(200);
  const pub = await call("POST", `/v2/service-versions/${versionId}/publish`, {
    token: st.providerToken,
  });
  expect(pub.status).toBe(200);
  expect(pub.body).toMatchObject({ status: "ACTIVE", qualification: { id: q.body.id } });
  return pub.body;
}

beforeAll(async () => {
  endpoint = await providerEndpoint();
  s = await startStack({ DEV_PROVIDER_ROUTES: JSON.stringify({ [ORIGIN]: endpoint.url }) });
  const { bootstrapPlatform } = await import("../src/cli/bootstrap.ts");
  const runner = await bootstrapPlatform(s.sql);
  const op = await bootstrapPlatform(s.sql, "catalog-operator", ["catalog:write", "audit:read"]);
  const tok = async (p: { principalId: string; clientSecret: string }) =>
    (
      await call("POST", "/v1/auth/token", {
        body: { principalId: p.principalId, clientSecret: p.clientSecret },
      })
    ).body.token as string;
  st.runnerToken = await tok(runner);
  const runnerToken = st.runnerToken;
  st.operatorToken = await tok(op);

  st.providerToken = await signIn(s.accounts.providerP);
  const org = await call("POST", "/v1/organizations", {
    token: st.providerToken,
    body: { name: "Provider V2", kind: "provider" },
  });
  const p = await call("POST", "/v1/providers", {
    token: st.providerToken,
    body: { displayName: "Provider V2" },
  });
  expect([org.status, p.status]).toEqual([201, 201]);
  st.providerId = p.body.id;
  const ch = await call("POST", `/v1/providers/${st.providerId}/challenge`, {
    token: st.providerToken,
    body: { endpoint: `${ORIGIN}/jobs` },
  });
  endpoint.serve(ch.body.challengeId, ch.body.token);
  const ok = await call(
    "POST",
    `/v1/providers/${st.providerId}/challenge/${ch.body.challengeId}/verify`,
    {
      token: st.providerToken,
    },
  );
  expect(ok.status).toBe(200);

  // A v1 API-replay service, published through the unchanged /v1 flow.
  const svc = await call("POST", "/v1/services", {
    token: st.providerToken,
    body: { slug: "api-checker", capability: "api_validation" },
  });
  st.v1Service = svc.body.id;
  const m1: ServiceManifest = {
    type: "fedora.service-manifest",
    schemaVersion: "1.0",
    serviceId: st.v1Service,
    version: "1.0.0",
    providerId: st.providerId,
    capability: "api_validation",
    endpoint: `${ORIGIN}/jobs`,
    inputSchemaRef: sha256Label("api-replay-v1-input"),
    outputSchemaRef: sha256Label("api-replay-v1-output"),
    evaluationProfile: "api-replay-v1",
    runtimeTier: "external",
    priceBaseUnits: "1600000",
    maxRuntimeSeconds: 120,
    maxConcurrency: 10,
    dataClassMax: "public",
    retentionDays: 7,
    trainingOnCustomerData: false,
    modelConfigDeclared: null,
    payoutAddress: s.accounts.providerP.address,
  };
  const v = await call("POST", `/v1/services/${st.v1Service}/versions`, {
    token: st.providerToken,
    body: { manifest: m1, signature: await sign(m1) },
  });
  expect(v.status).toBe(201);
  st.v1Version = v.body.id;
  const q = await call("POST", `/v1/service-versions/${st.v1Version}/qualifications`, {
    token: st.providerToken,
  });
  await call("POST", `/v1/qualifications/${q.body.id}/result`, {
    token: runnerToken,
    body: {
      status: "QUALIFIED",
      suiteHash: sha256Label("api-suite-v1"),
      report: { trials: 12, validDeliveries: 12 },
    },
  });
  const pub = await call("POST", `/v1/service-versions/${st.v1Version}/publish`, {
    token: st.providerToken,
  });
  expect(pub.status).toBe(200);
}, 120_000);

afterAll(async () => {
  await s?.stop();
  await endpoint?.close();
});

describe("catalog from reviewed code (PRD v2 §4, M-02)", () => {
  it("registers the reviewed api-replay-v1 profile version from its plugin, with evidence", async () => {
    const r = await call("GET", "/v2/profiles?categoryId=software.api", {
      token: st.providerToken,
    });
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({
      profileId: "api-replay-v1",
      version: "1.0.0",
      status: "tested_local",
      hireable: true,
      profileVersionHash: profileVersionHash(API_REPLAY_V1),
    });
    expect(r.body.data[0].statusEvidence).toMatch(/conformance\.test\.ts/);
  });

  it("lists the reviewed categories; only those with evidence are tested, every other one is planned", async () => {
    const r = await call("GET", "/v2/categories", { token: st.providerToken });
    expect(r.status).toBe(200);
    const byId = new Map<string, any>(r.body.data.map((c: any) => [c.categoryId, c]));
    expect(byId.size).toBe(13);
    expect(byId.get("software.api")).toMatchObject({
      status: "active_testnet",
      hireable: true,
      hireableServiceVersions: 1,
    });
    expect(byId.get("software.api").statusEvidence).toContain("aevum-deployment.md");
    // Categories tested locally from their own evidence; no service is published for them here.
    for (const id of SEEDED_HIREABLE.filter((x) => x !== "software.api")) {
      expect(byId.get(id), id).toMatchObject({
        status: "tested_local",
        hireable: true,
        hireableServiceVersions: 0,
      });
      expect(byId.get(id).statusEvidence, id).toMatch(/docs\/release-evidence\/step-\d+/);
    }
    for (const [id, c] of byId) {
      if (SEEDED_HIREABLE.includes(id)) continue;
      // Planned, or built but deliberately not hireable (software.code: ADR-011), as the catalog seeds it.
      const seeded =
        CATEGORY_CATALOG.find((e) => e.definition.categoryId === id)?.initialStatus ?? "planned";
      expect(c, id).toMatchObject({
        status: seeded,
        hireable: false,
        hireableServiceVersions: 0,
      });
    }
  });

  it("is idempotent and refuses a changed definition (categories are immutable)", async () => {
    const again = await syncRegistry(s.sql);
    expect(again).toEqual({
      categoriesAdded: [],
      profileVersionsAdded: [],
      v1VersionsBackfilled: 0,
    });
    const { CATEGORY_CATALOG } = await import("@fedora/catalog");
    const first = CATEGORY_CATALOG[0]!;
    const changed = {
      ...first,
      definition: { ...first.definition, description: "silently edited" },
    };
    await expect(syncRegistry(s.sql, { categories: [changed], profiles: [] })).rejects.toThrow(
      /immutable/,
    );
    await expect(
      s.sql`UPDATE categories SET definition_jcs = 'x' WHERE category_id = 'software.api'`,
    ).rejects.toThrow(/immutable/);
    await expect(
      s.sql`DELETE FROM categories WHERE category_id = 'data.transform'`,
    ).rejects.toThrow();
  });
});

describe("software.api backfill (ADR-010 §8)", () => {
  it("links the v1 API-replay version to software.api without changing its manifest or hash", async () => {
    const [row] = await s.sql<
      { category_id: string; category_source: string; manifest_jcs: string }[]
    >`
      SELECT category_id, category_source, manifest_jcs FROM service_versions WHERE id = ${st.v1Version}`;
    expect(row).toMatchObject({ category_id: "software.api", category_source: "v1_backfill" });
    const r = await call("GET", `/v2/service-versions/${st.v1Version}`, {
      token: st.providerToken,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      schemaVersion: "1.0",
      categoryId: "software.api",
      categorySource: "v1_backfill",
      capabilities: ["api.validate"],
      profiles: [{ id: "api-replay-v1", version: null, hash: null }],
      hireable: true,
    });
    expect(serviceVersionHash(r.body.manifest)).toBe(r.body.serviceVersionHash);
    // The category cannot be re-pointed once filled.
    await expect(
      s.sql`UPDATE service_versions SET category_id = 'data.transform' WHERE id = ${st.v1Version}`,
    ).rejects.toThrow(/immutable/);
  });

  it("keeps /v1 behavior: the v1 catalog still lists it with the v1 shape", async () => {
    const r = await call("GET", "/v1/services?capability=api_validation", {
      token: st.providerToken,
    });
    expect(r.status).toBe(200);
    expect(r.body.data.map((d: any) => d.serviceVersionId)).toEqual([st.v1Version]);
    expect(r.body.data[0].evaluationProfile).toBe("api-replay-v1");
  });

  it("lists it in the v2 catalog under software.api", async () => {
    const r = await call("GET", "/v2/services?categoryId=software.api", {
      token: st.providerToken,
    });
    expect(r.status).toBe(200);
    expect(r.body.category).toEqual({
      categoryId: "software.api",
      status: "active_testnet",
      hireable: true,
    });
    expect(r.body.data.map((d: any) => d.serviceVersionId)).toEqual([st.v1Version]);
  });
});

describe("G-03: unknown category or mismatched profile/schema is rejected explicitly", () => {
  it("rejects an unknown category on every v2 entry point", async () => {
    for (const [method, url, body] of [
      ["GET", "/v2/categories/nope.nothing", undefined],
      ["GET", "/v2/services?categoryId=nope.nothing", undefined],
      ["GET", "/v2/profiles?categoryId=nope.nothing", undefined],
      ["POST", "/v2/services", { slug: "x", categoryId: "nope.nothing" }],
    ] as const) {
      const r = await call(method, url, { token: st.providerToken, body });
      expect(r.status, url).toBe(422);
      expect(r.body.code, url).toBe("UNKNOWN_CATEGORY");
    }
  });

  it("registers a new non-QA category and profile from reviewed code (G-02)", async () => {
    const report = await syncRegistry(s.sql, {
      categories: [{ definition: CATEGORY, initialStatus: "planned", planStep: 0 }],
      profiles: [{ document: PROFILE, initialStatus: "planned" }],
    });
    expect(report.categoriesAdded).toEqual(["testkit.sum"]);
    expect(report.profileVersionsAdded).toEqual(["testkit-sum-v1@1.0.0"]);
    const svc = await call("POST", "/v2/services", {
      token: st.providerToken,
      body: { slug: "summer", categoryId: "testkit.sum" },
    });
    expect(svc.status).toBe(201);
    expect(svc.body).toMatchObject({ categoryId: "testkit.sum", categoryStatus: "planned" });
    st.v2Service = svc.body.id;
  });

  it("rejects mismatched profiles and schemas, and reserves nothing", async () => {
    const quotesBefore = (await s.sql`SELECT count(*)::int AS n FROM quotes`)[0]!.n;
    const cases: [string, Partial<ServiceManifestV2>, number, string][] = [
      [
        "unregistered profile",
        { profiles: [{ ...PROFILE_REF, version: "9.9.9" }] },
        422,
        "PROFILE_NOT_ENABLED",
      ],
      [
        "wrong profile hash",
        { profiles: [{ ...PROFILE_REF, hash: `0x${"00".repeat(32)}` }] },
        422,
        "PROFILE_NOT_ENABLED",
      ],
      ["runtime the profile lacks", { runtime: { tier: "private" } }, 422, "PROFILE_NOT_ENABLED"],
      [
        "input schema mismatch",
        { inputSchemaRef: sha256Label("other-input") },
        400,
        "VALIDATION_FAILED",
      ],
      [
        "output schema mismatch",
        { outputSchemaRef: PROFILE.schemas.input },
        400,
        "VALIDATION_FAILED",
      ],
      [
        "capability outside the category",
        { capabilities: ["api.validate"] },
        400,
        "VALIDATION_FAILED",
      ],
      ["risk tier the category forbids", { riskTier: "supervised" }, 400, "VALIDATION_FAILED"],
      ["restricted risk", { riskTier: "restricted" }, 400, "VALIDATION_FAILED"],
      [
        "wrong settlement token",
        { pricing: { mode: "fixed_job", token: s.escrow, baseUnits: "1" } },
        400,
        "VALIDATION_FAILED",
      ],
      ["category of another service", { categoryId: "software.api" }, 400, "VALIDATION_FAILED"],
    ];
    for (const [label, over, status, code] of cases) {
      const r = await publishV2(st.v2Service, manifestV2(over));
      expect(r.status, label).toBe(status);
      expect(r.body.code, label).toBe(code);
    }
    const bad = manifestV2();
    const wrongSigner = await s.accounts.ownerA.signMessage!({
      message: { raw: serviceVersionHash(bad) },
    });
    const r = await call("POST", `/v2/services/${st.v2Service}/versions`, {
      token: st.providerToken,
      body: { manifest: bad, signature: wrongSigner },
    });
    expect(r.status).toBe(400);
    // v1 manifests are refused on a v2 service, and v2 manifests on a v1 service.
    const onV1 = manifestV2({ serviceId: st.v1Service, categoryId: "software.api" });
    const v1OnV2 = await call("POST", `/v2/services/${st.v1Service}/versions`, {
      token: st.providerToken,
      body: { manifest: onV1, signature: await sign(onV1) },
    });
    expect(v1OnV2.status).toBe(400);
    expect(v1OnV2.body.message).toMatch(/v1 service/);
    const count =
      await s.sql`SELECT count(*)::int AS n FROM service_versions WHERE service_id = ${st.v2Service}`;
    expect(count[0]!.n).toBe(0);
    expect((await s.sql`SELECT count(*)::int AS n FROM quotes`)[0]!.n).toBe(quotesBefore);
  });

  it("answers /v1 in the v1 error vocabulary", async () => {
    // The v1 catalog never sees v2 rows, so it cannot produce a v2-only code; the mapping is unit-tested
    // and here the v1 schema enum still rejects a v2 category name as a plain validation error.
    const r = await call("GET", "/v1/services?capability=testkit.sum", { token: st.providerToken });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("VALIDATION_FAILED");
  });
});

describe("G-02 and M-02: a v2 service in a new category", () => {
  it("publishes an immutable, signed v2 version with no change to the money layer", async () => {
    const r = await publishV2(st.v2Service, manifestV2());
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      categoryId: "testkit.sum",
      status: "ENDPOINT_VERIFIED",
      hireable: false,
    });
    st.v2Version = r.body.id;
    expect(r.body.serviceVersionHash).toBe(serviceVersionHash(manifestV2()));
    const again = await publishV2(st.v2Service, manifestV2());
    expect(again.status).toBe(409);
    await expect(
      s.sql`UPDATE service_versions SET risk_tier = 'supervised' WHERE id = ${st.v2Version}`,
    ).rejects.toThrow(/immutable/);
    // The v1 routes do not operate on v2 versions (generic qualification is Step 4).
    const q = await call("POST", `/v1/service-versions/${st.v2Version}/qualifications`, {
      token: st.providerToken,
    });
    expect(q.status).toBe(404);
    const v1view = await call("GET", `/v1/service-versions/${st.v2Version}`, {
      token: st.providerToken,
    });
    expect(v1view.status).toBe(404);
  });

  it("stays unhireable while its category or profile is only planned (M-02)", async () => {
    const published = await qualifyAndPublishV2(st.v2Version);
    expect(published).toMatchObject({ hireable: false, notHireableReason: "category is planned" });
    const view = async () =>
      (await call("GET", `/v2/service-versions/${st.v2Version}`, { token: st.providerToken })).body;
    const listed = async () =>
      (await call("GET", "/v2/services?categoryId=testkit.sum", { token: st.providerToken })).body;

    expect(await view()).toMatchObject({
      hireable: false,
      notHireableReason: "category is planned",
    });
    expect((await listed()).data).toEqual([]);

    // Status moves one evidenced step at a time; skipping a gate or omitting evidence is refused.
    const move = (status: string, evidence?: string, token = st.operatorToken) =>
      call("POST", "/v2/categories/testkit.sum/status", {
        token,
        body: { status, ...(evidence ? { evidence } : {}) },
      });
    expect((await move("active_testnet", "x")).status).toBe(409);
    expect((await move("implemented", undefined, st.providerToken)).status).toBe(403);
    expect((await move("implemented")).status).toBe(200);
    const noEvidence = await move("tested_local");
    expect(noEvidence.status).toBe(409);
    expect(noEvidence.body.message).toMatch(/needs an evidence reference/);
    const tested = await move("tested_local", "apps/api/test-integration/registry-v2.test.ts run");
    expect(tested.body).toMatchObject({ status: "tested_local", hireable: true });

    expect(await view()).toMatchObject({
      hireable: false,
      notHireableReason: "profile testkit-sum-v1@1.0.0 is planned",
    });
    const pmove = (status: string, evidence?: string) =>
      call("POST", "/v2/profiles/testkit-sum-v1/versions/1.0.0/status", {
        token: st.operatorToken,
        body: { status, ...(evidence ? { evidence } : {}) },
      });
    expect((await pmove("implemented")).status).toBe(200);
    expect((await pmove("tested_local", "conformance kit run")).status).toBe(200);

    expect(await view()).toMatchObject({ hireable: true });
    const l = await listed();
    expect(l.data.map((d: any) => d.serviceVersionId)).toEqual([st.v2Version]);
    expect(l.data[0]).toMatchObject({
      schemaVersion: "2.0",
      capabilities: ["sum.rows"],
      profiles: [PROFILE_REF],
      riskTier: "low",
      runtimeTier: "external",
    });
    const cats = await call("GET", "/v2/categories?hireable=true", { token: st.providerToken });
    expect(cats.body.data.map((c: any) => c.categoryId).sort()).toEqual(
      [...SEEDED_HIREABLE, "testkit.sum"].sort(),
    );

    // Filters: a capability or data class it does not offer excludes it.
    const none = await call("GET", "/v2/services?categoryId=testkit.sum&dataClass=confidential", {
      token: st.providerToken,
    });
    expect(none.body.data).toEqual([]);

    // Suspension removes it at once, and history keeps every step with its evidence.
    expect((await move("suspended", "incident drill")).status).toBe(200);
    expect(await view()).toMatchObject({
      hireable: false,
      notHireableReason: "category is suspended",
    });
    expect((await move("tested_aevum", "x")).status).toBe(409);
    const detail = await call("GET", "/v2/categories/testkit.sum", { token: st.providerToken });
    expect(detail.body.statusHistory.map((h: any) => h.to)).toEqual([
      "planned",
      "implemented",
      "tested_local",
      "suspended",
    ]);
    expect(detail.body.statusHistory[0].actor).toBe("catalog-sync");
    expect(detail.body.profiles).toEqual([
      expect.objectContaining({ profileId: "testkit-sum-v1", status: "tested_local" }),
    ]);
    await expect(s.sql`DELETE FROM catalog_status_events`).rejects.toThrow(/append-only/);
  });

  it("refuses approved_pilot from tooling (real-money gates)", async () => {
    const r = await call("POST", "/v2/categories/software.api/status", {
      token: st.operatorToken,
      body: { status: "approved_pilot", evidence: "none" },
    });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/release gates/);
  });

  it("serves profile versions from real records", async () => {
    const r = await call("GET", "/v2/profiles?categoryId=testkit.sum", { token: st.providerToken });
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({
      profileId: "testkit-sum-v1",
      profileVersionHash: PROFILE_REF.hash,
      document: PROFILE,
    });
    const missing = await call("GET", "/v2/profiles/testkit-sum-v1/versions/2.0.0", {
      token: st.providerToken,
    });
    expect(missing.body.code).toBe("PROFILE_NOT_ENABLED");
    const planned = await call("GET", "/v2/services?categoryId=operations.workflow", {
      token: st.providerToken,
    });
    expect(planned.body).toEqual({
      data: [],
      nextCursor: null,
      category: { categoryId: "operations.workflow", status: "planned", hireable: false },
    });
  });
});
