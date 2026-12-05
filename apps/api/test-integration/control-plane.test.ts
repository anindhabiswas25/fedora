import { randomUUID } from "node:crypto";
import { newId, sha256Label } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ServiceManifest } from "@fedora/schemas";
import type { FastifyInstance } from "fastify";
import type { Account, Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobEscrowAbi, providerEndpoint, type Role, type Stack, startStack } from "./harness.ts";

/**
 * Step 3 exit gate (PRD Step 3): API-T01 tenant isolation, API-T03 expired/invalid quote, API-T04 wrong
 * version and malformed schema, plus onboarding, idempotency and a real on-chain fundJob from an issued
 * quote. Runs against a private Anvil chain and a throwaway database (see harness.ts).
 */

type Res = { status: number; body: any; headers: Record<string, unknown> };

function client(app: FastifyInstance) {
  return async (
    method: "GET" | "POST",
    url: string,
    opts: { token?: string; body?: unknown; key?: string | null; org?: string } = {},
  ): Promise<Res> => {
    const headers: Record<string, string> = {};
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.org) headers["fedora-org"] = opts.org;
    if (method === "POST" && opts.key !== null)
      headers["idempotency-key"] = opts.key ?? randomUUID();
    const r = await app.inject({
      method,
      url,
      headers,
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
    });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, headers: r.headers };
  };
}

let s: Stack;
let call: ReturnType<typeof client>;
let endpoint: Awaited<ReturnType<typeof providerEndpoint>>;
const ORIGIN = "https://provider-p.test";

async function signIn(account: Account): Promise<string> {
  const ch = await call("POST", "/v1/auth/wallet/challenge", {
    body: { address: account.address },
  });
  expect(ch.status).toBe(201);
  const signature = await account.signMessage!({ message: ch.body.message });
  const v = await call("POST", "/v1/auth/wallet/verify", {
    body: { challengeId: ch.body.challengeId, signature },
  });
  expect(v.status).toBe(201);
  return v.body.token;
}

async function org(token: string, kind: "customer" | "provider", name: string): Promise<string> {
  const r = await call("POST", "/v1/organizations", { token, body: { name, kind } });
  expect(r.status).toBe(201);
  return r.body.id;
}

function manifest(
  over: Partial<ServiceManifest> &
    Pick<ServiceManifest, "serviceId" | "providerId" | "payoutAddress">,
): ServiceManifest {
  return {
    type: "fedora.service-manifest",
    schemaVersion: "1.0",
    version: "1.0.0",
    capability: "api_validation",
    endpoint: `${ORIGIN}/jobs`,
    inputSchemaRef: sha256Label("api-replay-v1-input"),
    outputSchemaRef: sha256Label("api-replay-v1-output"),
    evaluationProfile: "api-replay-v1",
    runtimeTier: "external",
    priceBaseUnits: "1600000",
    maxRuntimeSeconds: 120,
    maxConcurrency: 1000,
    dataClassMax: "public",
    retentionDays: 7,
    trainingOnCustomerData: false,
    modelConfigDeclared: null,
    ...over,
  };
}

async function signManifest(account: Account, m: ServiceManifest): Promise<Hex> {
  return account.signMessage!({ message: { raw: serviceVersionHash(m) } });
}

// Shared state built up by the onboarding tests.
const st = {} as {
  providerToken: string;
  providerOrg: string;
  providerId: string;
  serviceId: string;
  svActive: string;
  svOther: string;
  platformToken: string;
  ownerAToken: string;
  orgA: string;
  targetA: string;
  mandateRowA: string;
  mandateIdA: Hex;
  ownerBToken: string;
  orgB: string;
  targetB: string;
  agentToken: string;
};

async function qualifyAndPublish(svId: string) {
  const q = await call("POST", `/v1/service-versions/${svId}/qualifications`, {
    token: st.providerToken,
  });
  expect(q.status).toBe(202);
  const r = await call("POST", `/v1/qualifications/${q.body.id}/result`, {
    token: st.platformToken,
    body: {
      status: "QUALIFIED",
      suiteHash: sha256Label("api-suite-v1"),
      report: { trials: 12, validDeliveries: 12 },
    },
  });
  expect(r.status).toBe(200);
  const p = await call("POST", `/v1/service-versions/${svId}/publish`, { token: st.providerToken });
  expect(p.status).toBe(200);
}

async function requestQuote(
  token: string,
  over: Record<string, unknown> = {},
  app?: FastifyInstance,
) {
  const c = app ? client(app) : call;
  return c("POST", "/v1/quotes", {
    token,
    body: {
      serviceVersionId: st.svActive,
      targetRef: st.targetA,
      suiteId: "api-suite-v1",
      mandateId: st.mandateIdA,
      maxTotalBaseUnits: "2000000",
      requiredEvaluation: "api-replay-v1",
      ...over,
    },
  });
}

async function signQuote(quote: any, signer: Role = "providerP"): Promise<Hex> {
  const td = quote.typedData;
  const message = Object.fromEntries(
    Object.entries(td.message as Record<string, string>).map(([k, v]) =>
      [
        "workerFee",
        "evaluatorFee",
        "platformFee",
        "quoteExpiry",
        "deliveryDeadline",
        "reviewDeadline",
      ].includes(k)
        ? [k, BigInt(v)]
        : [k, v],
    ),
  );
  return s.accounts[signer].signTypedData!({
    domain: td.domain,
    types: td.types,
    primaryType: td.primaryType,
    message,
  } as never);
}

beforeAll(async () => {
  endpoint = await providerEndpoint();
  s = await startStack({ DEV_PROVIDER_ROUTES: JSON.stringify({ [ORIGIN]: endpoint.url }) });
  call = client(s.app);
  const { bootstrapPlatform } = await import("../src/cli/bootstrap.ts");
  const runner = await bootstrapPlatform(s.sql);
  const t = await call("POST", "/v1/auth/token", {
    body: { principalId: runner.principalId, clientSecret: runner.clientSecret },
  });
  st.platformToken = t.body.token;
}, 60_000);

afterAll(async () => {
  await s?.stop();
  await endpoint?.close();
});

describe("identity (ADR-002)", () => {
  it("wallet sign-in is single-use and rejects a different signer", async () => {
    const a = s.accounts.ownerA;
    const ch = await call("POST", "/v1/auth/wallet/challenge", { body: { address: a.address } });
    expect(ch.body.message).toContain("Chain ID: 31337");
    const wrong = await s.accounts.ownerB.signMessage!({ message: ch.body.message });
    const bad = await call("POST", "/v1/auth/wallet/verify", {
      body: { challengeId: ch.body.challengeId, signature: wrong },
    });
    expect(bad.status).toBe(401);
    // The failed attempt consumed the challenge: a correct signature now fails too.
    const good = await a.signMessage!({ message: ch.body.message });
    const replay = await call("POST", "/v1/auth/wallet/verify", {
      body: { challengeId: ch.body.challengeId, signature: good },
    });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("AUTH_REQUIRED");
  });

  it("requires authentication and an organization", async () => {
    expect((await call("POST", "/v1/targets", { body: {} })).status).toBe(401);
    const tok = await signIn(s.accounts.agentA);
    const r = await call("GET", "/v1/me", { token: tok });
    expect(r.body.wallets).toEqual([s.accounts.agentA.address.toLowerCase()]);
    const noOrg = await call("POST", "/v1/services", {
      token: tok,
      body: { slug: "x", capability: "api_validation" },
    });
    expect(noOrg.status).toBe(403);
  });
});

describe("provider onboarding (exit gate: register, prove endpoint, publish manifest)", () => {
  it("registers a provider and proves its endpoint over HTTPS", async () => {
    st.providerToken = await signIn(s.accounts.providerP);
    st.providerOrg = await org(st.providerToken, "provider", "Provider P");
    const p = await call("POST", "/v1/providers", {
      token: st.providerToken,
      body: { displayName: "Provider P" },
    });
    expect(p.status).toBe(201);
    st.providerId = p.body.id;
    // A second registration (e.g. a client that lost its state) is refused and names the existing one.
    const again = await call("POST", "/v1/providers", {
      token: st.providerToken,
      body: { displayName: "Provider P" },
    });
    expect(again.status).toBe(409);
    expect(again.body.details.providerId).toBe(st.providerId);

    const ch = await call("POST", `/v1/providers/${st.providerId}/challenge`, {
      token: st.providerToken,
      body: { endpoint: `${ORIGIN}/jobs` },
    });
    expect(ch.status).toBe(201);
    expect(ch.body.url).toBe(`${ORIGIN}/.well-known/fedora-challenge/${ch.body.challengeId}`);

    const early = await call(
      "POST",
      `/v1/providers/${st.providerId}/challenge/${ch.body.challengeId}/verify`,
      {
        token: st.providerToken,
      },
    );
    expect(early.status).toBe(422);
    expect(early.body.details.reason).toBe("HTTP_404");

    endpoint.serve(ch.body.challengeId, ch.body.token);
    const ok = await call(
      "POST",
      `/v1/providers/${st.providerId}/challenge/${ch.body.challengeId}/verify`,
      {
        token: st.providerToken,
      },
    );
    expect(ok.status).toBe(200);
    expect(ok.body.verified).toBe(true);
  });

  it("refuses non-HTTPS, IP-literal and metadata endpoints before fetching anything", async () => {
    for (const [endpointUrl, reason] of [
      ["http://provider-p.test/jobs", "HTTPS_REQUIRED"],
      ["https://169.254.169.254/latest", "IP_LITERAL_HOST"],
      ["https://localhost/jobs", "LOCAL_HOSTNAME"],
      ["https://user:pw@provider-p.test/", "CREDENTIALS_IN_URL"],
    ] as const) {
      const r = await call("POST", `/v1/providers/${st.providerId}/challenge`, {
        token: st.providerToken,
        body: { endpoint: endpointUrl },
      });
      expect(r.status, endpointUrl).toBe(403);
      expect(r.body.details.reason).toBe(reason);
    }
  });

  it("publishes immutable, signed, monotonic manifest versions", async () => {
    const svc = await call("POST", "/v1/services", {
      token: st.providerToken,
      body: { slug: "api-checker", capability: "api_validation" },
    });
    const outsider = await signIn(s.accounts.ownerB);
    expect(svc.status).toBe(201);
    st.serviceId = svc.body.id;
    const base = {
      serviceId: st.serviceId,
      providerId: st.providerId,
      payoutAddress: s.accounts.providerP.address,
    };

    const m1 = manifest(base);
    // Signed by someone other than the payout address.
    const forged = await call("POST", `/v1/services/${st.serviceId}/versions`, {
      token: st.providerToken,
      body: { manifest: m1, signature: await signManifest(s.accounts.providerQ, m1) },
    });
    expect(forged.status).toBe(400);

    const v1 = await call("POST", `/v1/services/${st.serviceId}/versions`, {
      token: st.providerToken,
      body: { manifest: m1, signature: await signManifest(s.accounts.providerP, m1) },
    });
    expect(v1.status).toBe(201);
    expect(v1.body.status).toBe("ENDPOINT_VERIFIED");
    expect(v1.body.serviceVersionHash).toBe(serviceVersionHash(m1));
    st.svActive = v1.body.id;
    // An unpublished version is invisible outside the provider org.
    expect(
      (await call("GET", `/v1/service-versions/${v1.body.id}`, { token: outsider })).status,
    ).toBe(404);
    expect(
      (await call("GET", `/v1/service-versions/${v1.body.id}`, { token: st.providerToken })).status,
    ).toBe(200);

    const again = manifest({ ...base, priceBaseUnits: "1" });
    const dup = await call("POST", `/v1/services/${st.serviceId}/versions`, {
      token: st.providerToken,
      body: { manifest: again, signature: await signManifest(s.accounts.providerP, again) },
    });
    expect(dup.status).toBe(409);
    expect(dup.body.details.latest).toBe("1.0.0");

    const m2 = manifest({ ...base, version: "1.1.0" });
    const v2 = await call("POST", `/v1/services/${st.serviceId}/versions`, {
      token: st.providerToken,
      body: { manifest: m2, signature: await signManifest(s.accounts.providerP, m2) },
    });
    expect(v2.status).toBe(201);
    st.svOther = v2.body.id;

    // The database refuses edits to a stored manifest even if application code tried.
    await expect(
      s.sql`UPDATE service_versions SET price_base_units = 1 WHERE id = ${st.svActive}`,
    ).rejects.toThrow(/immutable/);
  });

  it("cannot publish before qualification; qualified versions become ACTIVE and listed", async () => {
    const early = await call("POST", `/v1/service-versions/${st.svActive}/publish`, {
      token: st.providerToken,
    });
    expect(early.status).toBe(409);
    // Providers cannot record their own qualification.
    const q = await call("POST", `/v1/service-versions/${st.svActive}/qualifications`, {
      token: st.providerToken,
    });
    const self = await call("POST", `/v1/qualifications/${q.body.id}/result`, {
      token: st.providerToken,
      body: {
        status: "QUALIFIED",
        suiteHash: sha256Label("x"),
        report: { trials: 1, validDeliveries: 1 },
      },
    });
    expect(self.status).toBe(403);
    await call("POST", `/v1/qualifications/${q.body.id}/result`, {
      token: st.platformToken,
      body: {
        status: "QUALIFIED",
        suiteHash: sha256Label("api-suite-v1"),
        report: { trials: 12, validDeliveries: 12 },
      },
    });
    expect(
      (
        await call("POST", `/v1/service-versions/${st.svActive}/publish`, {
          token: st.providerToken,
        })
      ).status,
    ).toBe(200);
    await qualifyAndPublish(st.svOther);

    const list = await call("GET", "/v1/services?capability=api_validation&profile=api-replay-v1", {
      token: st.providerToken,
    });
    expect(list.status).toBe(200);
    expect(list.body.data.map((d: any) => d.serviceVersionId).sort()).toEqual(
      [st.svActive, st.svOther].sort(),
    );
    expect(list.body.data[0].qualification.observed).toEqual({ validDeliveries: 12, trials: 12 });
  });
});

describe("customer authority: target and on-chain mandate", () => {
  it("registers a target and activates a mandate only after the owner signs on-chain", async () => {
    st.ownerAToken = await signIn(s.accounts.ownerA);
    st.orgA = await org(st.ownerAToken, "customer", "Customer A");
    const tgt = await call("POST", "/v1/targets", {
      token: st.ownerAToken,
      body: {
        name: "staging fixture",
        baseUrl: "https://staging.example.test",
        revision: sha256Label("staging-app@rev-1"),
        dataClass: "public",
        suites: [
          {
            suiteId: "api-suite-v1",
            suiteHash: sha256Label("api-suite-v1"),
            profile: "api-replay-v1",
          },
        ],
      },
    });
    expect(tgt.status).toBe(201);
    st.targetA = tgt.body.id;

    // The owner wallet must belong to the org: ownerB's address is refused.
    const stranger = await call("POST", "/v1/mandates/prepare", {
      token: st.ownerAToken,
      body: mandateBody(s.accounts.ownerB.address),
    });
    expect(stranger.status).toBe(403);

    const prep = await call("POST", "/v1/mandates/prepare", {
      token: st.ownerAToken,
      body: mandateBody(s.accounts.ownerA.address),
    });
    expect(prep.status).toBe(201);
    expect(prep.body.transactions.map((t: any) => t.description.split(" (")[0])).toEqual([
      "Create your Fedora vault",
      "Allow your vault to pull 10000000 base units of the stablecoin",
      "Deposit 10000000 base units into your vault",
      "Create the spending mandate",
      expect.stringMatching(/^Approve service/),
    ]);
    st.mandateRowA = prep.body.id;
    st.mandateIdA = prep.body.mandateId;

    // Before the owner signs anything, sync must not activate it.
    const before = await call("POST", `/v1/mandates/${st.mandateRowA}/sync`, {
      token: st.ownerAToken,
    });
    expect(before.body.status).toBe("PREPARED");
    const tooEarly = await requestQuote(st.ownerAToken);
    expect(tooEarly.status).toBe(403);
    expect(tooEarly.body.details.reasons).toEqual(["MANDATE_PREPARED"]);

    for (const tx of prep.body.transactions) await s.send("ownerA", tx);
    const after = await call("POST", `/v1/mandates/${st.mandateRowA}/sync`, {
      token: st.ownerAToken,
    });
    expect(after.status).toBe(200);
    expect(after.body.status).toBe("ACTIVE");
  });

  it("issues an agent service principal with only the scopes it needs", async () => {
    const p = await call("POST", "/v1/principals", {
      token: st.ownerAToken,
      body: { name: "buyer agent", scopes: ["quotes:create", "quotes:read", "jobs:prepare"] },
    });
    expect(p.status).toBe(201);
    const bad = await call("POST", "/v1/principals", {
      token: st.ownerAToken,
      body: { name: "x", scopes: ["provider:quotes:sign"] },
    });
    expect(bad.status).toBe(400);
    const t = await call("POST", "/v1/auth/token", {
      body: { principalId: p.body.principalId, clientSecret: p.body.clientSecret },
    });
    expect(t.status).toBe(201);
    st.agentToken = t.body.token;
    // The one-time secret is never persisted in the idempotency cache.
    const [cached] = await s.sql<{ body: string }[]>`
      SELECT response_body::text AS body FROM idempotency_keys WHERE response_body->>'principalId' = ${p.body.principalId}`;
    expect(cached?.body).not.toContain(p.body.clientSecret);
    expect(cached?.body).toContain("redacted");
    // An agent token cannot change authority.
    const r = await call("POST", "/v1/mandates/prepare", {
      token: st.agentToken,
      body: mandateBody(s.accounts.ownerA.address),
    });
    expect(r.status).toBe(403);
  });
});

function mandateBody(owner: string) {
  const now = Math.floor(Date.now() / 1000);
  return {
    ownerAddress: owner,
    agentAddress: s.accounts.agentA.address,
    validUntil: now + 7 * 86_400,
    maxJobDuration: 900,
    totalCap: "10000000",
    dailyCap: "6000000",
    perJobCap: "2000000",
    depositBaseUnits: "10000000",
    allowedServiceVersionIds: [st.svActive],
  };
}

describe("quotes: issue, provider signature, on-chain funding", () => {
  it("issues a signed quote that the vault accepts on-chain", async () => {
    const q = await requestQuote(st.agentToken);
    expect(q.status).toBe(202);
    expect(q.body.status).toBe("PENDING_SIGNATURE");
    expect(q.body.totals).toEqual({
      provider: "1600000",
      evaluator: "250000",
      platform: "150000",
      total: "2000000",
    });
    expect(q.body.agreement.deliveryDeadline - q.body.agreement.quoteExpiry).toBe(180);

    const pending = await call("GET", "/v1/provider/quotes", { token: st.providerToken });
    expect(pending.body.data.map((x: any) => x.quoteId)).toContain(q.body.quoteId);

    // Buyer cannot prepare funding before the provider signs.
    const early = await call("POST", "/v1/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: q.body.quoteId, mandateId: st.mandateIdA },
    });
    expect(early.status).toBe(409);

    const signed = await call("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
      token: st.providerToken,
      body: { signature: await signQuote(q.body) },
    });
    expect(signed.status).toBe(200);
    expect(signed.body.status).toBe("SIGNED");

    const prep = await call("POST", "/v1/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: q.body.quoteId, mandateId: st.mandateIdA },
    });
    expect(prep.status).toBe(200);
    await s.send("agentA", prep.body.transaction);
    const job = (await s.publicClient.readContract({
      address: s.escrow,
      abi: jobEscrowAbi,
      functionName: "getJob",
      args: [q.body.jobId],
    })) as { status: number; termsHash: Hex };
    expect(job.status).toBe(1); // FUNDED
    expect(job.termsHash).toBe(q.body.termsHash);
  });
});

describe("API-T03: expired or invalid quote", () => {
  it("rejects a signature from anyone but the quoted provider, and non-canonical signatures", async () => {
    const q = await requestQuote(st.agentToken);
    const wrong = await call("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
      token: st.providerToken,
      body: { signature: await signQuote(q.body, "providerQ") },
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe("VALIDATION_FAILED");
    const good = await signQuote(q.body);
    // High-s twin of a valid signature (s' = n - s, v flipped): same signer, but malleable.
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const sHigh = (n - BigInt(`0x${good.slice(66, 130)}`)).toString(16).padStart(64, "0");
    const v = good.slice(130) === "1b" ? "1c" : "1b";
    const malleable = `${good.slice(0, 66)}${sHigh}${v}`;
    const r = await call("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
      token: st.providerToken,
      body: { signature: malleable },
    });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/non-canonical/);
  });

  it("an expired quote cannot be signed or funded, and reads as EXPIRED", async () => {
    const q = await requestQuote(st.agentToken);
    const later = client(await s.appWithClockOffset(121));
    const read = await later("GET", `/v1/quotes/${q.body.quoteId}`, { token: st.agentToken });
    expect(read.body.status).toBe("EXPIRED");
    const sig = await later("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
      token: st.providerToken,
      body: { signature: await signQuote(q.body) },
    });
    expect(sig.status).toBe(409);
    expect(sig.body.code).toBe("QUOTE_EXPIRED");

    // Signed in time, but funding prepared after expiry.
    await call("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
      token: st.providerToken,
      body: { signature: await signQuote(q.body) },
    });
    const prep = await later("POST", "/v1/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: q.body.quoteId, mandateId: st.mandateIdA },
    });
    expect(prep.status).toBe(409);
    expect(prep.body.code).toBe("QUOTE_EXPIRED");
  });

  it("unknown quotes are 404; declined quotes cannot be signed", async () => {
    const unknown = await call("GET", `/v1/quotes/${newId("quote")}`, { token: st.agentToken });
    expect(unknown.status).toBe(404);
    const q = await requestQuote(st.agentToken);
    expect(
      (await call("POST", `/v1/quotes/${q.body.quoteId}/decline`, { token: st.providerToken }))
        .status,
    ).toBe(200);
    const r = await call("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
      token: st.providerToken,
      body: { signature: await signQuote(q.body) },
    });
    expect(r.status).toBe(409);
  });
});

describe("API-T04: wrong service version and malformed schema", () => {
  it("rejects malformed bodies with VALIDATION_FAILED", async () => {
    const cases: Record<string, unknown>[] = [
      { serviceVersionId: undefined },
      { extra: "field" },
      { mandateId: "0x1234" },
      { maxTotalBaseUnits: 2000000 },
      { maxTotalBaseUnits: "-1" },
      { requiredEvaluation: "api-replay-v9" },
    ];
    for (const over of cases) {
      const r = await requestQuote(st.agentToken, over);
      expect(r.status, JSON.stringify(over)).toBe(400);
      expect(r.body.code).toBe("VALIDATION_FAILED");
      expect(r.body.requestId).toMatch(/^req_/);
    }
    const badManifest = manifest({
      serviceId: st.serviceId,
      providerId: st.providerId,
      payoutAddress: s.accounts.providerP.address,
      version: "2.0.0",
    }) as unknown as Record<string, unknown>;
    badManifest.schemaVersion = "2.0";
    const r = await call("POST", `/v1/services/${st.serviceId}/versions`, {
      token: st.providerToken,
      body: { manifest: badManifest, signature: `0x${"11".repeat(65)}` },
    });
    expect(r.status).toBe(400);
  });

  it("unknown, unapproved, retired and mismatched versions are NO_ELIGIBLE_SERVICE with reasons", async () => {
    const unknown = await requestQuote(st.agentToken, { serviceVersionId: newId("sv") });
    expect(unknown.status).toBe(422);
    expect(unknown.body.details.reasons).toEqual(["SERVICE_VERSION_UNKNOWN"]);

    // svOther is active and qualified but not approved in this mandate.
    const notInMandate = await requestQuote(st.agentToken, { serviceVersionId: st.svOther });
    expect(notInMandate.status).toBe(422);
    expect(notInMandate.body.details.reasons).toEqual(["TUPLE_NOT_APPROVED_BY_MANDATE"]);

    const profile = await requestQuote(st.agentToken, { requiredEvaluation: "browser-replay-v1" });
    expect(profile.status).toBe(403);
    expect(profile.body.code).toBe("TARGET_NOT_APPROVED");

    const budget = await requestQuote(st.agentToken, { maxTotalBaseUnits: "1999999" });
    expect(budget.status).toBe(403);
    expect(budget.body.code).toBe("BUDGET_EXCEEDED");

    expect(
      (await call("POST", `/v1/service-versions/${st.svOther}/retire`, { token: st.providerToken }))
        .status,
    ).toBe(200);
    const retired = await requestQuote(st.agentToken, { serviceVersionId: st.svOther });
    expect(retired.status).toBe(422);
    expect(retired.body.details.reasons).toContain("SERVICE_NOT_ACTIVE");
  });

  it("every policy denial is audited with a reason", async () => {
    const r = await call("GET", "/v1/audit/events?decision=DENY&limit=100", {
      token: st.ownerAToken,
    });
    expect(r.status).toBe(200);
    const reasons = r.body.data.map((e: any) => e.reason);
    expect(reasons).toEqual(
      expect.arrayContaining([
        "MANDATE_PREPARED",
        "SERVICE_VERSION_UNKNOWN",
        "TUPLE_NOT_APPROVED_BY_MANDATE",
        "OVER_BUDGET",
      ]),
    );
    const [row] = await s.sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM outbox WHERE type = 'policy.denied'`;
    expect(row!.n).toBeGreaterThanOrEqual(reasons.length);
    await expect(s.sql`DELETE FROM audit_events`).rejects.toThrow(/append-only/);
  });
});

describe("API-T01: tenant isolation", () => {
  it("another customer cannot see or use A's quotes, targets, mandates or audit trail", async () => {
    st.ownerBToken = await signIn(s.accounts.ownerB);
    st.orgB = await org(st.ownerBToken, "customer", "Customer B");
    const q = await requestQuote(st.agentToken);
    expect(q.status).toBe(202);

    for (const url of [
      `/v1/quotes/${q.body.quoteId}`,
      `/v1/targets/${st.targetA}`,
      `/v1/mandates/${st.mandateRowA}`,
      `/v1/organizations/${st.orgA}`,
    ]) {
      const r = await call("GET", url, { token: st.ownerBToken });
      expect(r.status, url).toBe(404);
    }
    // Using A's mandate or target from B: the tenant comes from B's membership, so they are not found.
    const tgtB = await call("POST", "/v1/targets", {
      token: st.ownerBToken,
      body: {
        name: "b",
        baseUrl: "https://b.example.test",
        revision: sha256Label("b"),
        dataClass: "public",
        suites: [
          {
            suiteId: "api-suite-v1",
            suiteHash: sha256Label("api-suite-v1"),
            profile: "api-replay-v1",
          },
        ],
      },
    });
    st.targetB = tgtB.body.id;
    const useMandate = await requestQuote(st.ownerBToken, { targetRef: st.targetB });
    expect(useMandate.status).toBe(404);
    const useTarget = await requestQuote(st.ownerBToken, { targetRef: st.targetA });
    expect(useTarget.status).toBe(403);
    expect(useTarget.body.code).toBe("TARGET_NOT_APPROVED");
    // Fedora-Org cannot select an org the caller does not belong to.
    const spoof = await call("GET", `/v1/targets/${st.targetA}`, {
      token: st.ownerBToken,
      org: st.orgA,
    });
    expect(spoof.status).toBe(403);
    // B's audit trail holds none of A's events.
    const audit = await call("GET", "/v1/audit/events?limit=100", { token: st.ownerBToken });
    expect(audit.body.data.every((e: any) => e.subject !== q.body.quoteId)).toBe(true);
    const prep = await call("POST", "/v1/jobs/prepare", {
      token: st.ownerBToken,
      body: { quoteId: q.body.quoteId, mandateId: st.mandateIdA },
    });
    expect(prep.status).toBe(404);
  });

  it("a provider that was not quoted cannot read or sign the quote", async () => {
    const tokQ = await signIn(s.accounts.providerQ);
    await org(tokQ, "provider", "Provider Q");
    const q = await requestQuote(st.agentToken);
    expect((await call("GET", `/v1/quotes/${q.body.quoteId}`, { token: tokQ })).status).toBe(404);
    const r = await call("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
      token: tokQ,
      body: { signature: await signQuote(q.body, "providerQ") },
    });
    expect(r.status).toBe(404);
    const list = await call("GET", "/v1/provider/quotes", { token: tokQ });
    expect(list.body.data).toEqual([]);
  });
});

describe("idempotency (PRD §21)", () => {
  it("replays the same response for the same key and body, and conflicts on a different body", async () => {
    const key = randomUUID();
    const body = {
      serviceVersionId: st.svActive,
      targetRef: st.targetA,
      suiteId: "api-suite-v1",
      mandateId: st.mandateIdA,
      maxTotalBaseUnits: "2000000",
      requiredEvaluation: "api-replay-v1",
    };
    const a = await call("POST", "/v1/quotes", { token: st.agentToken, key, body });
    const b = await call("POST", "/v1/quotes", { token: st.agentToken, key, body });
    expect(b.status).toBe(a.status);
    expect(b.body.quoteId).toBe(a.body.quoteId);
    expect(b.headers["idempotent-replayed"]).toBe("true");
    const c = await call("POST", "/v1/quotes", {
      token: st.agentToken,
      key,
      body: { ...body, maxTotalBaseUnits: "2000001" },
    });
    expect(c.status).toBe(409);
    expect(c.body.code).toBe("IDEMPOTENCY_CONFLICT");
    const missing = await call("POST", "/v1/quotes", { token: st.agentToken, key: null, body });
    expect(missing.status).toBe(400);
    // Keys are scoped per principal: the owner may reuse the agent's key.
    const other = await call("POST", "/v1/quotes", { token: st.ownerAToken, key, body });
    expect(other.status).toBe(202);
    expect(other.body.quoteId).not.toBe(a.body.quoteId);
  });

  it("accepts an empty body sent as application/json, and rejects malformed JSON", async () => {
    const empty = await s.app.inject({
      method: "POST",
      url: `/v1/service-versions/${st.svActive}/retire`,
      headers: {
        authorization: `Bearer ${st.ownerAToken}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      payload: "",
    });
    expect(empty.statusCode).toBe(403); // reached the handler: customer orgs cannot retire versions
    const bad = await s.app.inject({
      method: "POST",
      url: "/v1/quotes",
      headers: {
        authorization: `Bearer ${st.agentToken}`,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      payload: "{not json",
    });
    expect(bad.statusCode).toBe(400);
    expect(JSON.parse(bad.body).code).toBe("VALIDATION_FAILED");
  });

  it("revoking a service principal invalidates its token immediately", async () => {
    const p = await call("POST", "/v1/principals", {
      token: st.ownerAToken,
      body: { name: "temp", scopes: ["quotes:read"] },
    });
    const t = await call("POST", "/v1/auth/token", {
      body: { principalId: p.body.principalId, clientSecret: p.body.clientSecret },
    });
    expect((await call("GET", "/v1/me", { token: t.body.token })).status).toBe(200);
    await call("POST", `/v1/principals/${p.body.principalId}/revoke`, { token: st.ownerAToken });
    expect((await call("GET", "/v1/me", { token: t.body.token })).status).toBe(401);
  });
});
