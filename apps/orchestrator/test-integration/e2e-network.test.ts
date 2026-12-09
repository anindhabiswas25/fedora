import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ServiceManifestV2 } from "@fedora/schemas";
import { type Address, erc20Abi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COMPUTE_REPLAY_V1,
  outputsOf,
  runComputation,
  SALES_BY_REGION,
} from "../../../categories/compute-batch/src/index.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import { bootstrapPlatform } from "../../api/src/cli/bootstrap.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import { onboardProvider, type Platform, startPlatform } from "./platform.ts";

/**
 * Step 15 exit gate (docs/PLAN-v2-platform.md; ADR-017), on a private chain:
 *   L-01    concurrent quotes for a lease's last unit: exactly one reservation; a released unit (expired
 *           quote) can be used again; a revoked lease and the window's end refuse
 *   E-04    an evaluator that is suspended, at capacity, declares a conflict or lacks the profile is
 *           excluded before funding; an evaluator that goes away after funding means expiry and refund
 *   SEC-03  a provider cannot register, activate or be its own evaluator
 *   plus    an independently operated evaluator (its own key) evaluates and settles a job
 */
let P: Platform;
let s: Stack;
const PRICE = "300000";
const evalKey = generatePrivateKey();
const evalAddr = privateKeyToAccount(evalKey).address;
const operatorHuman = privateKeyToAccount(generatePrivateKey());

const st = {} as {
  providerToken: string;
  providerId: string;
  providerOrgId: string;
  sp: { principalId: string; clientSecret: string };
  sv: { svId: string; svHash: Hex };
  customerOrgId: string;
  ownerToken: string;
  agentToken: string;
  mandateId: Hex;
  vault: Address;
  opToken: string;
  evalOrgId: string;
  evalToken: string;
  evaluatorId: string;
};

const balance = (who: Address) =>
  s.publicClient.readContract({
    address: s.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [who],
  });
const chainNow = async () => Number((await s.publicClient.getBlock()).timestamp);

const worker = () =>
  createProvider({
    apiUrl: P.baseUrl,
    principalId: st.sp.principalId,
    clientSecret: st.sp.clientSecret,
    privateKey: s.accounts.providerP.privateKey,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
    apiVersion: "2.0",
    quotes: { serviceVersions: { [st.sv.svHash]: PRICE } },
    handler: async (job) => {
      const r = runComputation(job.agreement.input as never);
      return {
        files: {
          "results.json": {
            bytes: new TextEncoder().encode(canonicalize(r)),
            mediaType: "application/json" as const,
          },
        },
        summary: {
          computation: r.computation,
          inputRows: r.inputRows,
          outputs: outputsOf(r),
        } as never,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        outputFile: "results.json",
      };
    },
  });

const intent = (over: Record<string, unknown> = {}) => ({
  type: "fedora.intent",
  schemaVersion: "2.0",
  categoryId: "compute.batch",
  requiredCapabilities: ["compute.aggregate"],
  serviceVersionId: st.sv.svId,
  input: SALES_BY_REGION,
  dataClass: "public",
  maxTotalBaseUnits: "700000",
  maxDurationSeconds: 900,
  mandateId: st.mandateId,
  ...over,
});

async function registerEvaluator(
  token: string,
  orgId: string,
  key: Hex,
  profiles: string[],
  capacity: number,
  conflicts: string[] = [],
) {
  const addr = privateKeyToAccount(key).address;
  const signature = await privateKeyToAccount(key).signMessage({
    message: `fedora:evaluator-registration:${orgId}:${addr.toLowerCase()}`,
  });
  return P.call("POST", "/v2/evaluators", {
    token,
    headers: { "fedora-org": orgId },
    body: { address: addr, signature, profiles, capacity, conflicts },
  });
}

beforeAll(async () => {
  P = await startPlatform();
  s = P.s;
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  const [pr] = await s.sql<
    { id: string; org_id: string }[]
  >`SELECT id, org_id FROM providers LIMIT 1`;
  st.providerId = pr!.id;
  st.providerOrgId = pr!.org_id;
  const d = COMPUTE_REPLAY_V1;
  const profile = profileRefOf(d);
  const svc = await P.call("POST", "/v2/services", {
    token: st.providerToken,
    body: { slug: "leased-compute", categoryId: "compute.batch" },
  });
  const m: ServiceManifestV2 = {
    type: "fedora.service-manifest",
    schemaVersion: "2.0",
    serviceId: svc.body.id,
    version: "1.0.0",
    providerId: st.providerId,
    categoryId: "compute.batch",
    capabilities: ["compute.aggregate"],
    profiles: [profile],
    inputSchemaRef: d.schemas.input,
    outputSchemaRef: d.schemas.output,
    runtime: { tier: "external", endpoint: `${P.origin}/jobs` },
    riskTier: "low",
    pricing: { mode: "fixed_job", token: s.token, baseUnits: PRICE },
    limits: { maxRuntimeSeconds: 60, maxConcurrency: 8 },
    dataPolicy: { maxClass: "public", retentionDays: 7, trainingAllowed: false },
    payoutAddress: s.accounts.providerP.address,
    modelConfigDeclared: null,
  };
  const v = await P.call("POST", `/v2/services/${svc.body.id}/versions`, {
    token: st.providerToken,
    body: {
      manifest: m,
      signature: await s.accounts.providerP.signMessage!({
        message: { raw: serviceVersionHash(m) },
      }),
    },
  });
  const q = await P.call(
    "POST",
    `/v2/service-versions/${v.body.id}/qualifications?profileId=${profile.id}`,
    {
      token: st.providerToken,
    },
  );
  await P.call("POST", `/v2/qualifications/${q.body.id}/result`, {
    token: P.platformToken,
    body: {
      status: "QUALIFIED",
      profile,
      goldSetHash: d.qualification.goldSetHash,
      report: { cases: 14, repeats: 2, trials: 28, validDeliveries: 28 },
    },
  });
  const pub = await P.call("POST", `/v2/service-versions/${v.body.id}/publish`, {
    token: st.providerToken,
  });
  expect(pub.body.hireable, JSON.stringify(pub.body)).toBe(true);
  st.sv = { svId: v.body.id, svHash: v.body.serviceVersionHash };

  // An independent evaluator operator; the platform's catalog operator activates its key.
  st.evalToken = await P.signIn(operatorHuman);
  const eo = await P.call("POST", "/v1/organizations", {
    token: st.evalToken,
    body: { name: "Independent Evaluators (synthetic)", kind: "evaluator" },
  });
  expect(eo.status, JSON.stringify(eo.body)).toBe(201);
  st.evalOrgId = eo.body.id;
  const reg = await registerEvaluator(
    st.evalToken,
    st.evalOrgId,
    evalKey,
    ["compute-replay-v1"],
    3,
  );
  expect(reg.status, JSON.stringify(reg.body)).toBe(201);
  st.evaluatorId = reg.body.evaluatorId;
  const op = await bootstrapPlatform(s.sql, "catalog-operator", ["catalog:write", "audit:read"]);
  st.opToken = (
    await P.call("POST", "/v1/auth/token", {
      body: { principalId: op.principalId, clientSecret: op.clientSecret },
    })
  ).body.token;
  const act = await P.call("POST", `/v2/evaluators/${st.evaluatorId}/activate`, {
    token: st.opToken,
    body: {},
  });
  expect(act.body.status, JSON.stringify(act.body)).toBe("ACTIVE");
  await s.publicClient.request({
    method: "anvil_setBalance" as never,
    params: [evalAddr, "0x56BC75E2D63100000"] as never,
  });

  st.ownerToken = await P.signIn(s.accounts.ownerA);
  const org = await P.call("POST", "/v1/organizations", {
    token: st.ownerToken,
    body: { name: "Customer", kind: "customer" },
  });
  st.customerOrgId = org.body.id;
  const prep = await P.call("POST", "/v1/mandates/prepare", {
    token: st.ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: Math.floor(Date.now() / 1000) + 7 * 86_400,
      maxJobDuration: 900,
      totalCap: "20000000",
      dailyCap: "20000000",
      perJobCap: "700000",
      depositBaseUnits: "20000000",
      allowedServiceVersionIds: [st.sv.svId],
      evaluatorIds: [st.evaluatorId],
    },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(201);
  for (const tx of prep.body.transactions) await s.send("ownerA", tx);
  await P.call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: st.ownerToken });
  st.mandateId = prep.body.mandateId;
  st.vault = (await s.sql<{ vault: string }[]>`SELECT vault FROM mandates LIMIT 1`)[0]!
    .vault as Address;
  st.agentToken = (
    await P.servicePrincipal(st.ownerToken, [
      "quotes:create",
      "quotes:read",
      "jobs:prepare",
      "jobs:fund",
      "jobs:read",
    ])
  ).token;
  st.sp = await P.servicePrincipal(st.providerToken, ["provider:jobs", "provider:quotes:sign"]);
}, 300_000);

afterAll(async () => {
  await P?.stop();
});

async function lease(totalUnits: number, maxConcurrent: number, endIn = 86_400) {
  const now = await chainNow();
  const offer = await P.call("POST", "/v2/leases", {
    token: st.providerToken,
    body: {
      serviceVersionId: st.sv.svId,
      buyerOrgId: st.customerOrgId,
      startAt: now - 60,
      endAt: now + endIn,
      totalUnits,
      maxConcurrent,
    },
  });
  expect(offer.status, JSON.stringify(offer.body)).toBe(201);
  expect(offer.body.status).toBe("OFFERED");
  // Not usable until the buyer accepts.
  const early = await P.call("POST", "/v2/quotes", {
    token: st.agentToken,
    body: intent({ leaseId: offer.body.leaseId }),
  });
  expect(early.body.details?.reasons).toEqual(["LEASE_OFFERED"]);
  const acc = await P.call("POST", `/v2/leases/${offer.body.leaseId}/accept`, {
    token: st.ownerToken,
    body: {},
  });
  expect(acc.body.status).toBe("ACTIVE");
  return offer.body.leaseId as string;
}

describe("L-01: a lease's last unit is reserved exactly once", () => {
  it("two concurrent quotes for one remaining unit: one reservation, one refusal", async () => {
    const id = await lease(1, 5);
    const [a, b] = await Promise.all([
      P.call("POST", "/v2/quotes", { token: st.agentToken, body: intent({ leaseId: id }) }),
      P.call("POST", "/v2/quotes", { token: st.agentToken, body: intent({ leaseId: id }) }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([202, 403]);
    const refused = a.status === 403 ? a : b;
    expect(refused.body.details.reasons).toEqual(["LEASE_EXHAUSTED"]);
    const view = await P.call("GET", `/v2/leases/${id}`, { token: st.ownerToken });
    expect(view.body.units).toMatchObject({ total: 1, reserved: 1, used: 0, remaining: 0 });
    const [{ n }] =
      (await s.sql`SELECT count(*)::int AS n FROM lease_reservations WHERE lease_id = ${id}`) as unknown as [
        { n: number },
      ];
    expect(n).toBe(1);
  });

  it("an unfunded quote's unit is released when it expires; a delivered job uses its unit", async () => {
    const id = await lease(1, 1);
    const q = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ leaseId: id }),
    });
    expect(q.status).toBe(202);
    // Let the quote expire unfunded (quote TTL is 120 s in the test configuration).
    await s.sql`UPDATE quotes SET quote_expiry = now() - interval '1 second' WHERE id = ${q.body.quoteId}`;
    const again = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ leaseId: id }),
    });
    expect(again.status, JSON.stringify(again.body)).toBe(202);
    const w = worker();
    await w.signPendingQuotes();
    const prep = await P.call("POST", "/v2/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: again.body.quoteId, mandateId: st.mandateId },
    });
    const txHash = await s.send("agentA", prep.body.transaction);
    await P.call("POST", `/v2/jobs/${again.body.jobId}/fund`, {
      token: st.agentToken,
      body: { txHash },
    });
    await P.pumpUntil(async () => {
      await w.pollOnce();
      const [j] = await s.sql<
        { status: string }[]
      >`SELECT status FROM jobs WHERE job_id = ${again.body.jobId}`;
      return j?.status === "COMPLETED";
    }, "settled");
    const view = await P.call("GET", `/v2/leases/${id}`, { token: st.ownerToken });
    expect(view.body.units).toMatchObject({
      total: 1,
      used: 1,
      reserved: 0,
      released: 1,
      remaining: 0,
    });
  });

  it("a revoked lease and a lease past its end refuse new reservations", async () => {
    const id = await lease(5, 5);
    await P.call("POST", `/v2/leases/${id}/revoke`, { token: st.providerToken, body: {} });
    const r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ leaseId: id }),
    });
    expect(r.body.details.reasons).toEqual(["LEASE_REVOKED"]);
    const short = await lease(5, 5, 30);
    await P.rpc("evm_increaseTime", [31]);
    await P.mine();
    const late = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ leaseId: short }),
    });
    expect(late.body.details.reasons).toEqual(["LEASE_OUTSIDE_WINDOW"]);
  });
});

describe("independent evaluator: its own key evaluates and settles", () => {
  it("a job quoted with the external evaluator is signed by that evaluator, not the platform's", async () => {
    const q = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ evaluatorId: st.evaluatorId }),
    });
    expect(q.status, JSON.stringify(q.body)).toBe(202);
    expect(q.body.agreement.evaluator.toLowerCase()).toBe(evalAddr.toLowerCase());
    const w = worker();
    await w.signPendingQuotes();
    const prep = await P.call("POST", "/v2/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: q.body.quoteId, mandateId: st.mandateId },
    });
    const txHash = await s.send("agentA", prep.body.transaction);
    await P.call("POST", `/v2/jobs/${q.body.jobId}/fund`, {
      token: st.agentToken,
      body: { txHash },
    });
    const ext = P.externalEvaluator(evalKey);
    await P.pumpUntil(async () => {
      await w.pollOnce();
      const [j] = await s.sql<
        { id: string; status: string }[]
      >`SELECT id, status FROM jobs WHERE job_id = ${q.body.jobId}`;
      if (j?.status === "SUBMITTED") await ext.evaluateJob(j.id);
      return j?.status === "COMPLETED";
    }, "settled by the external evaluator");
    const [e] = await s.sql<{ evaluator: string }[]>`
      SELECT e.evaluator FROM evaluations e JOIN jobs j ON j.id = e.job_row_id WHERE j.job_id = ${q.body.jobId}`;
    expect(e!.evaluator).toBe(evalAddr.toLowerCase());
    // The evaluator's own fee is credited and paid to its own address.
    await P.pumpUntil(async () => {
      const [c] = await s.sql<{ paid: string; credited: string }[]>`
        SELECT c.paid::text, c.credited::text FROM claims c JOIN jobs j ON j.id = c.job_row_id
         WHERE j.job_id = ${q.body.jobId} AND c.beneficiary = ${evalAddr.toLowerCase()}`;
      return c !== undefined && c.paid === c.credited && c.paid !== "0";
    }, "evaluator fee paid");
  });
});

describe("E-04: conflicted or unavailable evaluators are excluded before funding", () => {
  it("lacking the profile, declaring a conflict, at capacity or suspended: refused with the reason", async () => {
    const other = await registerEvaluator(
      st.evalToken,
      st.evalOrgId,
      generatePrivateKey(),
      ["browser-replay-v1"],
      5,
    );
    await P.call("POST", `/v2/evaluators/${other.body.evaluatorId}/activate`, {
      token: st.opToken,
      body: {},
    });
    let r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ evaluatorId: other.body.evaluatorId }),
    });
    expect(r.body.details.reasons).toEqual(["EVALUATOR_PROFILE_UNSUPPORTED"]);

    const conflicted = await registerEvaluator(
      st.evalToken,
      st.evalOrgId,
      generatePrivateKey(),
      ["compute-replay-v1"],
      5,
      [st.providerOrgId],
    );
    await P.call("POST", `/v2/evaluators/${conflicted.body.evaluatorId}/activate`, {
      token: st.opToken,
      body: {},
    });
    r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ evaluatorId: conflicted.body.evaluatorId }),
    });
    expect(r.body.details.reasons).toEqual(["EVALUATOR_DECLARED_CONFLICT"]);

    const tiny = await registerEvaluator(
      st.evalToken,
      st.evalOrgId,
      generatePrivateKey(),
      ["compute-replay-v1"],
      1,
    );
    await P.call("POST", `/v2/evaluators/${tiny.body.evaluatorId}/activate`, {
      token: st.opToken,
      body: {},
    });
    // The buyer approves this evaluator in a mandate of its own.
    const m2 = await P.call("POST", "/v1/mandates/prepare", {
      token: st.ownerToken,
      body: {
        ownerAddress: s.accounts.ownerA.address,
        agentAddress: s.accounts.agentA.address,
        validUntil: Math.floor(Date.now() / 1000) + 7 * 86_400,
        maxJobDuration: 900,
        totalCap: "5000000",
        dailyCap: "5000000",
        perJobCap: "700000",
        allowedServiceVersionIds: [st.sv.svId],
        evaluatorIds: [tiny.body.evaluatorId],
      },
    });
    expect(m2.status, JSON.stringify(m2.body)).toBe(201);
    for (const tx of m2.body.transactions) await s.send("ownerA", tx);
    await P.call("POST", `/v1/mandates/${m2.body.id}/sync`, { token: st.ownerToken });
    const tinyIntent = () =>
      intent({ evaluatorId: tiny.body.evaluatorId, mandateId: m2.body.mandateId });
    const first = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: tinyIntent(),
    });
    expect(first.status).toBe(202);
    r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: tinyIntent(),
    });
    expect(r.body.details.reasons).toEqual(["EVALUATOR_AT_CAPACITY"]);

    await P.call("POST", `/v2/evaluators/${tiny.body.evaluatorId}/suspend`, {
      token: st.opToken,
      body: { reason: "operator incident" },
    });
    await s.sql`UPDATE quotes SET quote_expiry = now() - interval '1 second' WHERE id = ${first.body.quoteId}`;
    r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: tinyIntent(),
    });
    expect(r.body.details.reasons).toEqual(["EVALUATOR_UNAVAILABLE"]);
  });

  it("an evaluator that goes away after funding: no verdict, so the job expires and the vault is refunded", async () => {
    const q = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ evaluatorId: st.evaluatorId }),
    });
    const w = worker();
    await w.signPendingQuotes();
    const prep = await P.call("POST", "/v2/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: q.body.quoteId, mandateId: st.mandateId },
    });
    const txHash = await s.send("agentA", prep.body.transaction);
    await P.call("POST", `/v2/jobs/${q.body.jobId}/fund`, {
      token: st.agentToken,
      body: { txHash },
    });
    await P.pumpUntil(async () => {
      await w.pollOnce();
      const [j] = await s.sql<
        { status: string }[]
      >`SELECT status FROM jobs WHERE job_id = ${q.body.jobId}`;
      return j?.status === "SUBMITTED";
    }, "submitted");
    // The external evaluator never runs; the platform's own evaluator is not assigned and does not sign.
    const now = await chainNow();
    await P.rpc("evm_increaseTime", [q.body.agreement.reviewDeadline - now + 1]);
    await P.pumpUntil(async () => {
      const [c] = await s.sql<{ paid: string }[]>`
        SELECT c.paid::text FROM claims c JOIN jobs j ON j.id = c.job_row_id
         WHERE j.job_id = ${q.body.jobId} AND c.beneficiary = ${st.vault.toLowerCase()}`;
      return c?.paid === "700000";
    }, "refund");
    const [e] = await s.sql`SELECT 1 FROM evaluations e JOIN jobs j ON j.id = e.job_row_id
                             WHERE j.job_id = ${q.body.jobId} AND e.decision <> 'INCONCLUSIVE'`;
    expect(e).toBeUndefined();
  });
});

describe("SEC-03: a provider cannot approve or be its own evaluator", () => {
  it("cannot register an evaluator, cannot activate one, and its own key or organization is a conflict", async () => {
    // A provider organization holds no evaluator scope.
    const reg = await registerEvaluator(
      st.providerToken,
      st.providerOrgId,
      s.accounts.providerP.privateKey,
      ["compute-replay-v1"],
      5,
    );
    expect(reg.status).toBe(403);
    // Nor can it activate one.
    const pending = await registerEvaluator(
      st.evalToken,
      st.evalOrgId,
      generatePrivateKey(),
      ["compute-replay-v1"],
      5,
    );
    const act = await P.call("POST", `/v2/evaluators/${pending.body.evaluatorId}/activate`, {
      token: st.providerToken,
      body: {},
    });
    expect(act.status).toBe(403);
    // The provider sets up an "independent" evaluator org holding its own payout key: a conflict.
    const provHuman = await P.signIn(s.accounts.providerQ);
    const shell = await P.call("POST", "/v1/organizations", {
      token: provHuman,
      body: { name: "Shell evaluator", kind: "evaluator" },
    });
    const own = await registerEvaluator(
      provHuman,
      shell.body.id,
      s.accounts.providerP.privateKey,
      ["compute-replay-v1"],
      5,
    );
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    await P.call("POST", `/v2/evaluators/${own.body.evaluatorId}/activate`, {
      token: st.opToken,
      body: {},
    });
    const r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ evaluatorId: own.body.evaluatorId }),
    });
    expect(r.status).toBe(403);
    expect(r.body.details.reasons).toContain("EVALUATOR_IS_PROVIDER");
    // The provider's own owner runs an evaluator organization with a fresh key: still a conflict.
    const provOwner = await P.signIn(s.accounts.providerP);
    const side = await P.call("POST", "/v1/organizations", {
      token: provOwner,
      body: { name: "Side evaluator", kind: "evaluator" },
    });
    expect(side.status, JSON.stringify(side.body)).toBe(201);
    const fresh = await registerEvaluator(
      provOwner,
      side.body.id,
      generatePrivateKey(),
      ["compute-replay-v1"],
      5,
    );
    expect(fresh.status, JSON.stringify(fresh.body)).toBe(201);
    await P.call("POST", `/v2/evaluators/${fresh.body.evaluatorId}/activate`, {
      token: st.opToken,
      body: {},
    });
    const viaFresh = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ evaluatorId: fresh.body.evaluatorId }),
    });
    expect(viaFresh.status).toBe(403);
    expect(viaFresh.body.details.reasons).toContain("EVALUATOR_SHARES_PEOPLE_WITH_PROVIDER");
    // A key that does not belong to the registrant cannot be registered at all.
    const stolen = await P.call("POST", "/v2/evaluators", {
      token: st.evalToken,
      body: {
        address: s.accounts.evaluator.address,
        signature: await privateKeyToAccount(generatePrivateKey()).signMessage({ message: "x" }),
        profiles: ["compute-replay-v1"],
        capacity: 1,
      },
    });
    expect(stolen.status).toBe(403);
  });
});

describe("GET /v2/leases: each side sees its own leases, newest first", () => {
  it("provider and buyer lists match the database; a stranger sees none", async () => {
    const asBuyer = { "fedora-org": st.customerOrgId };
    const rows = await s.sql<{ id: string; provider_org_id: string }[]>`
      SELECT id, provider_org_id FROM leases WHERE buyer_org_id = ${st.customerOrgId} ORDER BY id DESC`;
    expect(rows.length).toBeGreaterThan(1);
    const buyer = await P.call("GET", "/v2/leases?limit=100", {
      token: st.ownerToken,
      headers: asBuyer,
    });
    expect(buyer.status, JSON.stringify(buyer.body)).toBe(200);
    expect(buyer.body.data.map((l: any) => l.leaseId)).toEqual(rows.map((r) => r.id));
    expect(buyer.body.data.every((l: any) => l.side === "buyer")).toBe(true);

    const provider = await P.call("GET", "/v2/leases?side=provider&limit=100", {
      token: st.providerToken,
      headers: { "fedora-org": st.providerOrgId },
    });
    expect(provider.status, JSON.stringify(provider.body)).toBe(200);
    expect(provider.body.data.map((l: any) => l.leaseId)).toEqual(
      rows.filter((r) => r.provider_org_id === st.providerOrgId).map((r) => r.id),
    );
    expect(provider.body.data.every((l: any) => l.side === "provider")).toBe(true);
    // The buyer is never the provider side here.
    expect(
      (await P.call("GET", "/v2/leases?side=provider", { token: st.ownerToken, headers: asBuyer }))
        .body.data,
    ).toEqual([]);

    const revoked = await P.call("GET", "/v2/leases?status=REVOKED&limit=100", {
      token: st.ownerToken,
    });
    expect(revoked.body.data.length).toBeGreaterThan(0);
    expect(revoked.body.data.every((l: any) => l.status === "REVOKED")).toBe(true);

    const tok = await P.signIn(privateKeyToAccount(generatePrivateKey()));
    await P.call("POST", "/v1/organizations", {
      token: tok,
      body: { name: "stranger", kind: "customer" },
    });
    expect((await P.call("GET", "/v2/leases", { token: tok })).body.data).toEqual([]);
  });
});
