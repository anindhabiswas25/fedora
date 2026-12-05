import { randomUUID } from "node:crypto";
import { sha256Label } from "@fedora/domain";
import { API_HEALTHY_V1, METADATA_FILE, RESULTS_FILE } from "@fedora/profiles";
import { deliveryTypedData, evidenceHash, serviceVersionHash, termsHash } from "@fedora/qday";
import type { ServiceManifest } from "@fedora/schemas";
import { fixtureRevision } from "@fedora/staging-app";
import type { Account, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildManifest,
  createProvider,
  type JobHandler,
} from "../../../packages/provider-sdk-ts/src/index.ts";
import { referenceHandler } from "../../../providers/reference-api/src/index.ts";
import {
  providerEndpoint,
  type Role,
  type Stack,
  startStack,
} from "../../api/test-integration/harness.ts";
import {
  type ApiClient,
  GOLD_CASES,
  qualificationAgreement,
  qualifyPending,
  type SignedPassport,
  verifyPassport,
} from "../src/index.ts";

/**
 * The platform qualification runner against the real API:
 *   - the first-party reference version is measured in-process;
 *   - a third-party provider is measured on ITS OWN worker: the runner creates unfunded trials, the
 *     provider SDK leases and runs them and delivers signed evidence, the evaluator replays each one;
 *   - a third-party version whose worker fabricates results fails, with the counts to show why.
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
): Promise<{ svId: string; svcId: string; providerId: string; api: ApiClient }> {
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
  const svId = await addVersion(role, api, svc.body.id, p.body.id, "1.0.0");
  return { svId, svcId: svc.body.id, providerId: p.body.id, api };
}

/** A new signed version of a service, with qualification requested. */
async function addVersion(
  role: Role,
  api: ApiClient,
  serviceId: string,
  providerId: string,
  version: string,
): Promise<string> {
  const account = s.accounts[role];
  const m: ServiceManifest = {
    type: "fedora.service-manifest",
    schemaVersion: "1.0",
    serviceId,
    version,
    providerId,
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
  const v = await api.post(`/v1/services/${serviceId}/versions`, {
    manifest: m,
    signature: await account.signMessage!({ message: { raw: serviceVersionHash(m) } }),
  });
  expect(v.status).toBe(201);
  expect((await api.post(`/v1/service-versions/${v.body.id}/qualifications`, {})).status).toBe(202);
  return v.body.id;
}

let firstParty: Awaited<ReturnType<typeof onboard>>;
let thirdParty: Awaited<ReturnType<typeof onboard>>;
let lyingSvId: string;
let lyingHash: Hex;
let worker: ReturnType<typeof createProvider>;
let workerRunning = true;
let workerLoop: Promise<void>;
let workerSecret: { principalId: string; clientSecret: string };
const trialsRun: string[] = [];

/**
 * The third-party provider's worker: honest reference behaviour for 1.0.0; for 1.1.0 it never runs the
 * suite and reports every test as passed (self-consistent evidence, hashes line up).
 */
const thirdPartyHandler = (): JobHandler => {
  const honest = referenceHandler({ allowPrivate: true });
  return async (job) => {
    const r = await honest(job);
    if (job.agreement.serviceVersionHash.toLowerCase() !== lyingHash || "refuse" in r) return r;
    const results = JSON.parse(Buffer.from(r.files[RESULTS_FILE]!.bytes).toString("utf8"));
    results.observations = results.observations.map((o: Record<string, unknown>) => ({
      ...o,
      outcome: "PASS",
      status: 200,
      error: null,
    }));
    const bytes = new TextEncoder().encode(JSON.stringify(results));
    const n = results.observations.length;
    return {
      ...r,
      files: { ...r.files, [RESULTS_FILE]: { bytes, mediaType: "application/json" } },
      summary: { executed: n, passed: n, failed: 0, errors: 0 },
    };
  };
};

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
  lyingSvId = await addVersion(
    "providerQ",
    thirdParty.api,
    thirdParty.svcId,
    thirdParty.providerId,
    "1.1.0",
  );
  lyingHash = (await thirdParty.api.get(`/v1/service-versions/${lyingSvId}`)).body
    .serviceVersionHash;

  // The third-party worker: its own principal (job scope only) and its own process loop on the SDK.
  const sp = await thirdParty.api.post("/v1/principals", {
    name: "worker",
    scopes: ["provider:jobs"],
  });
  expect(sp.status).toBe(201);
  workerSecret = { principalId: sp.body.principalId, clientSecret: sp.body.clientSecret };
  const apiUrl = await s.app.listen({ port: 0, host: "127.0.0.1" });
  worker = createProvider({
    apiUrl,
    principalId: sp.body.principalId,
    clientSecret: sp.body.clientSecret,
    privateKey: s.accounts.providerQ.privateKey,
    rpcUrl: s.rpcUrl,
    chainId: s.config.chainId,
    escrow: s.escrow,
    handler: thirdPartyHandler(),
  });
  workerLoop = (async () => {
    while (workerRunning) {
      const r = await worker.pollTrialOnce().catch(() => ({ kind: "idle" as const }));
      if (r.kind !== "idle") trialsRun.push(r.kind);
      else await new Promise((res) => setTimeout(res, 50));
    }
  })();
}, 120_000);

afterAll(async () => {
  workerRunning = false;
  await workerLoop;
  await endpoint?.close();
  await s?.stop();
});

describe("qualification runner", () => {
  it("qualifies first-party in-process and third-party on its own worker; a lying worker fails", async () => {
    const results = await qualifyPending(platform, {
      assessorKey,
      assessorOrganization: "Fedora platform (first-party assessor)",
      cases: GOLD_CASES,
      chainId: s.config.chainId,
      trialPollMs: 50,
    });
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ serviceVersionId: firstParty.svId, recorded: "QUALIFIED" }),
        expect.objectContaining({ serviceVersionId: thirdParty.svId, recorded: "QUALIFIED" }),
        expect.objectContaining({ serviceVersionId: lyingSvId, recorded: "FAILED" }),
      ]),
    );
    expect((await platform.get("/v1/qualifications?status=QUALIFYING")).body.data).toEqual([]);

    // Every worker case of each third-party version ran as a trial on the provider's worker.
    const workerTrials = GOLD_CASES.filter((c) => c.actor === "reference").reduce(
      (n, c) => n + c.repeat,
      0,
    );
    const trials = await s.sql<{ status: string; n: number }[]>`
      SELECT status, count(*)::int AS n FROM qualification_trials GROUP BY status ORDER BY status`;
    expect(trials.reduce((n, r) => n + r.n, 0)).toBe(2 * workerTrials);
    expect(trials.map((r) => r.status).sort()).toEqual(["DELIVERED", "REFUSED"]);
    expect(trialsRun).toHaveLength(2 * workerTrials);

    // The passports say who ran the cases; the honest third party's counts are its own.
    const reports = await s.sql<{ service_version_id: string; report: any }[]>`
      SELECT service_version_id, report FROM qualifications`;
    const by = (id: string) => reports.find((r) => r.service_version_id === id)?.report;
    expect(by(firstParty.svId).passport.observed.executedBy).toBe("platform-reference-runner");
    const honest = by(thirdParty.svId);
    expect(honest.passport.observed.executedBy).toBe("provider-worker");
    expect(honest.passport.subject.provider.toLowerCase()).toBe(
      s.accounts.providerQ.address.toLowerCase(),
    );
    expect(honest.validDeliveries).toBe(honest.trials);
    expect(honest.provider.defectsDetected).toBe(honest.provider.knownDefects);
    // The lying worker: its fabricated "all passed" reports were replayed and rejected.
    const liar = by(lyingSvId);
    expect(liar.provider.defectsDetected).toBe(0);
    expect(liar.provider.knownDefects).toBeGreaterThan(0);
    expect(liar.validDeliveries).toBeLessThan(liar.trials);
  }, 300_000);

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
      qualifyPending(firstParty.api, {
        assessorKey,
        assessorOrganization: "x",
        cases: GOLD_CASES,
        chainId: s.config.chainId,
      }),
    ).rejects.toThrow(/HTTP 403/);
  });

  it("trial routes refuse the wrong subject, other tenants, forged signatures and mismatched files", async () => {
    workerRunning = false; // from here on this test drives the provider side by hand
    await workerLoop;
    const svId = await addVersion(
      "providerQ",
      thirdParty.api,
      thirdParty.svcId,
      thirdParty.providerId,
      "1.2.0",
    );
    const sv = (await thirdParty.api.get(`/v1/service-versions/${svId}`)).body;
    const qualificationId = (await platform.get("/v1/qualifications?status=QUALIFYING")).body
      .data[0].id;
    const now = Math.floor(Date.now() / 1000);
    const subject = {
      provider: s.accounts.providerQ.address,
      serviceVersionHash: sv.serviceVersionHash,
      chainId: s.config.chainId,
    };
    const agreement = qualificationAgreement(
      API_HEALTHY_V1,
      fixtureRevision("rev-1"),
      now,
      subject,
    );
    const create = (a: unknown, api: ApiClient = platform, trialNo = 1) =>
      api.post(`/v1/qualifications/${qualificationId}/trials`, {
        caseId: "valid-healthy",
        trialNo,
        agreement: a,
        targetBaseUrl: "http://127.0.0.1:9",
      });

    // Only the platform creates trials, and only for the version's own address, hash and chain.
    expect((await create(agreement, thirdParty.api)).status).toBe(403);
    const wrong = await create({
      ...agreement,
      provider: s.accounts.providerP.address.toLowerCase(),
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.details.problems).toEqual(["provider"]);
    const created = await create(agreement);
    expect(created.status).toBe(201);
    expect((await create(agreement)).status).toBe(409); // a trial number is used once

    // Another provider's worker does not see it.
    const pSp = await firstParty.api.post("/v1/principals", {
      name: "w",
      scopes: ["provider:jobs"],
    });
    const pTok = await client().post("/v1/auth/token", {
      principalId: pSp.body.principalId,
      clientSecret: pSp.body.clientSecret,
    });
    expect((await client(pTok.body.token).post("/v1/provider/trials/lease", {})).status).toBe(204);

    const qTok = await client().post("/v1/auth/token", workerSecret);
    const q = client(qTok.body.token);
    const lease = await q.post("/v1/provider/trials/lease", {});
    expect(lease.status).toBe(200);
    expect(lease.body.trialId).toBe(created.body.id);
    const withLease = async (path: string, body: unknown, token = lease.body.leaseToken) => {
      const r = await s.app.inject({
        method: "POST",
        url: `/v1/provider/trials/${lease.body.trialId}/${path}`,
        headers: {
          authorization: `Bearer ${qTok.body.token}`,
          "idempotency-key": randomUUID(),
          "fedora-lease": token,
        },
        payload: body as object,
      });
      return { status: r.statusCode, body: JSON.parse(r.body) };
    };

    const bytes = new TextEncoder().encode(JSON.stringify({ observations: [] }));
    const meta = new TextEncoder().encode(JSON.stringify({ runner: "test" }));
    const manifest = buildManifest({
      agreement,
      attemptId: lease.body.attemptId,
      files: {
        [RESULTS_FILE]: { bytes, mediaType: "application/json" },
        [METADATA_FILE]: { bytes: meta, mediaType: "application/json" },
      },
      summary: { executed: 0, passed: 0, failed: 0, errors: 0 },
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
    });
    const typed = deliveryTypedData(s.config.chainId, s.escrow, {
      jobId: agreement.jobId,
      termsHash: termsHash(agreement),
      evidenceHash: evidenceHash(manifest),
    }) as never;
    const files = {
      [RESULTS_FILE]: Buffer.from(bytes).toString("base64"),
      [METADATA_FILE]: Buffer.from(meta).toString("base64"),
    };
    const goodSig = await s.accounts.providerQ.signTypedData!(typed);

    // A signature from anyone but the agreement's provider is refused.
    const forged = await withLease("delivery", {
      manifest,
      files,
      deliverySignature: await s.accounts.providerP.signTypedData!(typed),
    });
    expect(forged.status).toBe(400);
    expect(forged.body.message).toMatch(/not from the provider/);
    // Files that differ from the manifest are refused.
    const altered = await withLease("delivery", {
      manifest,
      files: { ...files, [RESULTS_FILE]: Buffer.from("{}").toString("base64") },
      deliverySignature: goodSig,
    });
    expect(altered.status).toBe(422);
    // A wrong lease token gets nothing.
    expect(
      (await withLease("delivery", { manifest, files, deliverySignature: goodSig }, "x".repeat(40)))
        .status,
    ).toBe(404);
    // The real delivery is recorded once; the trial cannot then be refused or delivered again.
    const ok = await withLease("delivery", { manifest, files, deliverySignature: goodSig });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.evidenceHash).toBe(evidenceHash(manifest));
    expect((await withLease("refuse", { reasons: ["TOO_LATE"] })).status).toBe(409);
    const read = await platform.get(`/v1/qualification-trials/${lease.body.trialId}`);
    expect(read.body).toMatchObject({ status: "DELIVERED", files, deliverySignature: goodSig });
    // Providers cannot read trial outcomes.
    expect((await q.get(`/v1/qualification-trials/${lease.body.trialId}`)).status).toBe(403);
  });
});
