import { randomUUID } from "node:crypto";
import { sha256Label } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ServiceManifest } from "@fedora/schemas";
import type { Account } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  providerEndpoint,
  type Role,
  type Stack,
  startStack,
} from "../../api/test-integration/harness.ts";
import {
  type ApiClient,
  GOLD_CASES,
  qualifyPending,
  type SignedPassport,
  verifyPassport,
} from "../src/index.ts";

/**
 * The platform qualification runner against the real API: it measures and records the first-party
 * reference version, signs a passport the catalog then shows, and refuses to record anything about a
 * third-party version whose worker it did not run.
 */
let s: Stack;
let endpoint: Awaited<ReturnType<typeof providerEndpoint>>;
let platform: ApiClient;
const ORIGIN = "https://provider.test";
const assessorKey = generatePrivateKey();

function client(token?: string): ApiClient {
  const go = async (method: "GET" | "POST", url: string, body?: unknown) => {
    const r = await s.app.inject({
      method,
      url,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(method === "POST" ? { "idempotency-key": randomUUID() } : {}),
      },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  return { get: (u) => go("GET", u), post: (u, b) => go("POST", u, b) };
}

async function signIn(account: Account): Promise<string> {
  const anon = client();
  const ch = await anon.post("/v1/auth/wallet/challenge", { address: account.address });
  const signature = await account.signMessage!({ message: ch.body.message });
  const v = await anon.post("/v1/auth/wallet/verify", {
    challengeId: ch.body.challengeId,
    signature,
  });
  return v.body.token;
}

/** Onboards a provider up to a version that has requested qualification. */
async function onboard(
  role: Role,
  name: string,
): Promise<{ svId: string; providerId: string; api: ApiClient }> {
  const account = s.accounts[role];
  const api = client(await signIn(account));
  expect((await api.post("/v1/organizations", { name, kind: "provider" })).status).toBe(201);
  const p = await api.post("/v1/providers", { displayName: name });
  const ch = await api.post(`/v1/providers/${p.body.id}/challenge`, { endpoint: `${ORIGIN}/jobs` });
  endpoint.serve(ch.body.challengeId, ch.body.token);
  expect(
    (await api.post(`/v1/providers/${p.body.id}/challenge/${ch.body.challengeId}/verify`, {}))
      .status,
  ).toBe(200);
  const svc = await api.post("/v1/services", {
    slug: `svc-${role.toLowerCase()}`,
    capability: "api_validation",
  });
  const m: ServiceManifest = {
    type: "fedora.service-manifest",
    schemaVersion: "1.0",
    serviceId: svc.body.id,
    version: "1.0.0",
    providerId: p.body.id,
    capability: "api_validation",
    endpoint: `${ORIGIN}/jobs`,
    inputSchemaRef: sha256Label("api-replay-v1-input"),
    outputSchemaRef: sha256Label("api-replay-v1-output"),
    evaluationProfile: "api-replay-v1",
    runtimeTier: "managed",
    payoutAddress: account.address,
    priceBaseUnits: "1600000",
    maxRuntimeSeconds: 120,
    maxConcurrency: 10,
    dataClassMax: "public",
    retentionDays: 7,
    trainingOnCustomerData: false,
    modelConfigDeclared: null,
  };
  const v = await api.post(`/v1/services/${svc.body.id}/versions`, {
    manifest: m,
    signature: await account.signMessage!({ message: { raw: serviceVersionHash(m) } }),
  });
  expect(v.status).toBe(201);
  expect((await api.post(`/v1/service-versions/${v.body.id}/qualifications`, {})).status).toBe(202);
  return { svId: v.body.id, providerId: p.body.id, api };
}

let firstParty: Awaited<ReturnType<typeof onboard>>;
let thirdParty: Awaited<ReturnType<typeof onboard>>;

beforeAll(async () => {
  endpoint = await providerEndpoint();
  s = await startStack({ DEV_PROVIDER_ROUTES: JSON.stringify({ [ORIGIN]: endpoint.url }) });
  const { bootstrapPlatform } = await import("../../api/src/cli/bootstrap.ts");
  const runner = await bootstrapPlatform(s.sql);
  const t = await client().post("/v1/auth/token", {
    principalId: runner.principalId,
    clientSecret: runner.clientSecret,
  });
  platform = client(t.body.token);
  firstParty = await onboard("providerP", "Fedora Reference");
  thirdParty = await onboard("providerQ", "Someone Else");
  // Operator decision, not an API: mark the platform's own reference provider as first-party.
  await s.sql`UPDATE providers SET first_party = true WHERE id = ${firstParty.providerId}`;
}, 120_000);

afterAll(async () => {
  await endpoint?.close();
  await s?.stop();
});

describe("qualification runner", () => {
  it("qualifies the first-party version, leaves the third-party one untouched", async () => {
    const results = await qualifyPending(platform, {
      assessorKey,
      assessorOrganization: "Fedora platform (first-party assessor)",
      cases: GOLD_CASES,
    });
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ serviceVersionId: firstParty.svId, recorded: "QUALIFIED" }),
        {
          qualificationId: expect.any(String),
          serviceVersionId: thirdParty.svId,
          skipped: "THIRD_PARTY_RUNNER",
        },
      ]),
    );
    // The third-party request is still waiting; nothing was recorded about it.
    const pending = await platform.get("/v1/qualifications?status=QUALIFYING");
    expect(pending.body.data.map((q: { serviceVersionId: string }) => q.serviceVersionId)).toEqual([
      thirdParty.svId,
    ]);
  }, 120_000);

  it("the provider sees raw counts and a passport that verifies against the assessor and version", async () => {
    const sv = await firstParty.api.get(`/v1/service-versions/${firstParty.svId}`);
    expect(sv.status).toBe(200);
    expect(sv.body.status).toBe("QUALIFIED");
    const [row] = await s.sql<{ report: any; expires_at: Date }[]>`
      SELECT report, expires_at FROM qualifications WHERE service_version_id = ${firstParty.svId}`;
    expect(row?.report.trials).toBe(row?.report.provider.eligibleAttempts);
    expect(row?.report.validDeliveries).toBe(row?.report.trials);
    expect(row?.report.evaluator.falseAccept).toBe(0);
    const sp: SignedPassport = {
      passport: row?.report.passport,
      passportHash: row?.report.passportHash,
      signature: row?.report.passportSignature,
    };
    expect(sp.passport.subject.serviceVersionHash).toBe(sv.body.serviceVersionHash);
    expect(sp.passport.subject.provider.toLowerCase()).toBe(
      s.accounts.providerP.address.toLowerCase(),
    );
    expect(
      await verifyPassport(sp, {
        assessor: privateKeyToAccount(assessorKey).address,
        serviceVersionHash: sv.body.serviceVersionHash,
        now: Math.floor(Date.now() / 1000),
      }),
    ).toEqual({ ok: true });
  });

  it("only the platform may run qualification", async () => {
    await expect(
      qualifyPending(firstParty.api, { assessorKey, assessorOrganization: "x", cases: GOLD_CASES }),
    ).rejects.toThrow(/HTTP 403/);
  });
});
