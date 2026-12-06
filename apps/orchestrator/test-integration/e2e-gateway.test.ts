import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { serviceVersionHash } from "@fedora/qday";
import type { ServiceManifestV2 } from "@fedora/schemas";
import { type Address, erc20Abi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PAYROLL_INPUT,
  SYNTHETIC_PAYROLL,
  TENANT_POLICY_V1,
} from "../../../categories/enterprise-private/src/index.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import {
  auditChainIntact,
  createGatewayHandler,
  type GatewayPolicy,
  policyHashOf,
  readAudit,
} from "../../gateway/src/index.ts";
import { onboardProvider, type Platform, startPlatform } from "./platform.ts";

/**
 * Step 14 exit gate (docs/PLAN-v2-platform.md; ADR-016), on a private chain:
 *   E-02  a job asking the gateway for an unapproved connector is refused by the gateway's local policy,
 *         recorded in its local audit log and by the platform; no data is read
 *   plus  an approved private job settles with only aggregates and a signed receipt leaving the gateway
 *         (the synthetic names never reach the platform); an offline gateway does not fall back to any
 *         other provider: the job expires and the vault is refunded
 */
let P: Platform;
let s: Stack;
const PRICE = "300000";
const gatewayKey = generatePrivateKey();
const gatewayAddress = privateKeyToAccount(gatewayKey).address;
const dir = mkdtempSync(path.join(tmpdir(), "fedora-gw-e2e-"));
const dataDir = path.join(dir, "data");
const retentionDir = path.join(dir, "retained");
const auditPath = path.join(dir, "audit.jsonl");
const POLICY: GatewayPolicy = {
  type: "fedora.gateway-policy",
  schemaVersion: "1.0",
  gatewayId: "acme-hr-gateway",
  connectors: {
    "hr-warehouse": {
      kind: "csv-file",
      allowedOperations: ["aggregate"],
      datasets: { "payroll-2026": "payroll.csv" },
    },
  },
  minGroupSize: 3,
  egress: [],
};

const st = {} as {
  providerToken: string;
  providerId: string;
  sp: { principalId: string; clientSecret: string };
  sv: { svcId: string; svId: string; svHash: Hex };
  orgId: string;
  ownerToken: string;
  agentToken: string;
  mandateId: Hex;
  vault: Address;
};

const balance = (who: Address) =>
  s.publicClient.readContract({
    address: s.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [who],
  });

const gateway = () => {
  const gw = createGatewayHandler({ policy: POLICY, dataDir, retentionDir, auditPath, gatewayKey });
  return createProvider({
    apiUrl: P.baseUrl,
    principalId: st.sp.principalId,
    clientSecret: st.sp.clientSecret,
    privateKey: s.accounts.providerP.privateKey,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
    apiVersion: "2.0",
    quotes: { serviceVersions: { [st.sv.svHash]: PRICE } },
    handler: gw.handle,
  });
};

const intent = (over: Record<string, unknown> = {}) => ({
  type: "fedora.intent",
  schemaVersion: "2.0",
  categoryId: "enterprise.private",
  requiredCapabilities: ["private.service"],
  serviceVersionId: st.sv.svId,
  input: { ...PAYROLL_INPUT, gateway: gatewayAddress, policyHash: policyHashOf(POLICY), ...over },
  dataClass: "confidential",
  maxTotalBaseUnits: "700000",
  maxDurationSeconds: 900,
  mandateId: st.mandateId,
});

async function quoteAndFund(i: unknown, w: ReturnType<typeof gateway>) {
  const q = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: i });
  expect(q.status, JSON.stringify(q.body)).toBe(202);
  await w.signPendingQuotes();
  const prep = await P.call("POST", "/v2/jobs/prepare", {
    token: st.agentToken,
    body: { quoteId: q.body.quoteId, mandateId: st.mandateId },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(200);
  const txHash = await s.send("agentA", prep.body.transaction);
  await P.call("POST", `/v2/jobs/${q.body.jobId}/fund`, { token: st.agentToken, body: { txHash } });
  await P.pumpUntil(
    async () =>
      (await P.call("GET", `/v2/jobs/${q.body.jobId}`, { token: st.agentToken })).body?.dispatch ===
      "DISPATCHED",
    "dispatch",
  );
  return { jobId: q.body.jobId as Hex, agreement: q.body.agreement };
}

const jobStatus = async (jobId: Hex) =>
  (await s.sql<{ status: string }[]>`SELECT status FROM jobs WHERE job_id = ${jobId}`)[0]?.status;

beforeAll(async () => {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, "payroll.csv"), SYNTHETIC_PAYROLL);
  P = await startPlatform();
  s = P.s;
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  st.providerId = (await s.sql<{ id: string }[]>`SELECT id FROM providers LIMIT 1`)[0]!.id;
  // The private service: runtime "private" (the customer's gateway), no endpoint, private catalog.
  const d = TENANT_POLICY_V1;
  const profile = profileRefOf(d);
  const svc = await P.call("POST", "/v2/services", {
    token: st.providerToken,
    body: { slug: "acme-hr-gateway", categoryId: "enterprise.private", visibility: "private" },
  });
  const m: ServiceManifestV2 = {
    type: "fedora.service-manifest",
    schemaVersion: "2.0",
    serviceId: svc.body.id,
    version: "1.0.0",
    providerId: st.providerId,
    categoryId: "enterprise.private",
    capabilities: ["private.service"],
    profiles: [profile],
    inputSchemaRef: d.schemas.input,
    outputSchemaRef: d.schemas.output,
    runtime: { tier: "private" },
    riskTier: "supervised",
    pricing: { mode: "fixed_job", token: s.token, baseUnits: PRICE },
    limits: { maxRuntimeSeconds: 60, maxConcurrency: 4 },
    dataPolicy: { maxClass: "confidential", retentionDays: 7, trainingAllowed: false },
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
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  const q = await P.call(
    "POST",
    `/v2/service-versions/${v.body.id}/qualifications?profileId=${profile.id}`,
    {
      token: st.providerToken,
    },
  );
  expect(q.status, JSON.stringify(q.body)).toBeLessThan(300);
  const rec = await P.call("POST", `/v2/qualifications/${q.body.id}/result`, {
    token: P.platformToken,
    body: {
      status: "QUALIFIED",
      profile,
      goldSetHash: d.qualification.goldSetHash,
      report: { cases: 11, repeats: 2, trials: 22, validDeliveries: 22 },
    },
  });
  expect(rec.status, JSON.stringify(rec.body)).toBe(200);
  const pub = await P.call("POST", `/v2/service-versions/${v.body.id}/publish`, {
    token: st.providerToken,
  });
  expect(pub.body.hireable, JSON.stringify(pub.body)).toBe(true);
  st.sv = { svcId: svc.body.id, svId: v.body.id, svHash: v.body.serviceVersionHash };

  st.ownerToken = await P.signIn(s.accounts.ownerA);
  const org = await P.call("POST", "/v1/organizations", {
    token: st.ownerToken,
    body: { name: "Acme (synthetic)", kind: "customer" },
  });
  st.orgId = org.body.id;
  await P.call("POST", `/v2/services/${st.sv.svcId}/access/grant`, {
    token: st.providerToken,
    body: { orgId: st.orgId },
  });
  // Tenant policy: only private runtimes; nothing else may take this work.
  await P.call("PUT", "/v2/policy", {
    token: st.ownerToken,
    body: {
      type: "fedora.tenant-policy",
      schemaVersion: "1.0",
      allowedRuntimeTiers: ["private"],
      exportDestinations: [],
    },
  });
  const prep = await P.call("POST", "/v1/mandates/prepare", {
    token: st.ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: Math.floor(Date.now() / 1000) + 7 * 86_400,
      maxJobDuration: 900,
      totalCap: "10000000",
      dailyCap: "10000000",
      perJobCap: "700000",
      depositBaseUnits: "10000000",
      allowedServiceVersionIds: [st.sv.svId],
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

describe("customer gateway on a private chain", () => {
  it("a public service cannot declare a private runtime (it would skip endpoint verification)", async () => {
    const d = TENANT_POLICY_V1;
    const svc = await P.call("POST", "/v2/services", {
      token: st.providerToken,
      body: { slug: "fake-private", categoryId: "enterprise.private" },
    });
    const m: ServiceManifestV2 = {
      type: "fedora.service-manifest",
      schemaVersion: "2.0",
      serviceId: svc.body.id,
      version: "1.0.0",
      providerId: st.providerId,
      categoryId: "enterprise.private",
      capabilities: ["private.service"],
      profiles: [profileRefOf(d)],
      inputSchemaRef: d.schemas.input,
      outputSchemaRef: d.schemas.output,
      runtime: { tier: "private" },
      riskTier: "supervised",
      pricing: { mode: "fixed_job", token: s.token, baseUnits: PRICE },
      limits: { maxRuntimeSeconds: 60, maxConcurrency: 4 },
      dataPolicy: { maxClass: "confidential", retentionDays: 7, trainingAllowed: false },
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
    expect(v.status).toBe(400);
    expect(JSON.stringify(v.body)).toContain("private runtimes are private-catalog only");
  });

  it("an approved private job: aggregates and a signed receipt leave; the names never do; it settles", async () => {
    const w = gateway();
    const { jobId } = await quoteAndFund(intent(), w);
    await P.pumpUntil(async () => {
      await w.pollOnce();
      return (await jobStatus(jobId)) === "COMPLETED";
    }, "settled");
    const rc = (await P.call("GET", `/v2/jobs/${jobId}/receipt`, { token: st.agentToken })).body;
    expect(rc.outcome).toMatchObject({ settlementPath: "ACCEPTED" });
    expect(rc.outcome.subjectOutcome).toMatchObject({
      rows: 7,
      groups: 2,
      suppressedGroups: 1,
      attestedBy: gatewayAddress.toLowerCase(),
      notAssessed: ["correctness-of-the-private-computation", "contents-of-the-private-data"],
    });
    // Everything the platform holds for this job: no synthetic name, no salary row.
    const held = await s.sql<{ manifest_jcs: string }[]>`
      SELECT e.manifest_jcs FROM executions e JOIN jobs j ON j.id = e.job_row_id WHERE j.job_id = ${jobId}`;
    const files = (await P.call("GET", `/v2/jobs/${jobId}/artifacts`, { token: st.agentToken }))
      .body.files;
    let platformBytes = JSON.stringify(held);
    for (const f of files) {
      const u = await P.call("GET", `/v2/jobs/${jobId}/artifacts/${f.name}/url`, {
        token: st.agentToken,
      });
      const r = await fetch(u.body.url);
      platformBytes += await r.text();
    }
    expect(platformBytes).not.toMatch(/Canary-/);
    expect(platformBytes).toMatch(/"rawEvidenceSha256"/);
    // The raw evidence is retained inside the gateway only.
    expect(readFileSync(path.join(retentionDir, `${jobId}.json`), "utf8")).toMatch(
      /Canary-Ana Example/,
    );
  });

  it("E-02: a job asking for an unapproved connector is refused locally, audited locally and by the platform", async () => {
    const w = gateway();
    const { jobId } = await quoteAndFund(
      intent({ connector: "crm-export", datasetRef: "contacts" }),
      w,
    );
    const out = await w.pollOnce();
    expect(out).toMatchObject({ kind: "refused", reasons: ["CONNECTOR_NOT_APPROVED"] });
    const local = readAudit(auditPath).filter((e) => e.jobId === jobId);
    expect(local).toEqual([
      expect.objectContaining({
        decision: "DENY",
        reasons: ["CONNECTOR_NOT_APPROVED"],
        connector: "crm-export",
      }),
    ]);
    expect(auditChainIntact(auditPath)).toBe(true);
    const platformAudit = await s.sql<{ action: string; reason: string | null }[]>`
      SELECT action, reason FROM audit_events WHERE subject = ${jobId} AND action LIKE '%refus%'`;
    expect(platformAudit.length, JSON.stringify(platformAudit)).toBeGreaterThan(0);
    // Nothing was read or retained for it.
    expect(() => readFileSync(path.join(retentionDir, `${jobId}.json`))).toThrow();
  });

  it("an offline gateway: no fallback to any other provider; the job expires and the vault is refunded", async () => {
    const w = gateway();
    const quotesBefore = (await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!
      .n;
    const { jobId, agreement } = await quoteAndFund(intent(), w);
    const vaultBefore = await balance(st.vault);
    // The gateway never polls. Past the delivery deadline, the keeper expires the job.
    const now = Number((await s.publicClient.getBlock()).timestamp);
    await P.rpc("evm_increaseTime", [agreement.deliveryDeadline - now + 1]);
    await P.pumpUntil(async () => (await jobStatus(jobId)) === "EXPIRED", "expired");
    // This job's full total goes back to the vault (the refused E-02 job expires and refunds too).
    await P.pumpUntil(async () => {
      const [c] = await s.sql<{ paid: string }[]>`
        SELECT c.paid::text FROM claims c JOIN jobs j ON j.id = c.job_row_id
         WHERE j.job_id = ${jobId} AND c.beneficiary = ${st.vault.toLowerCase()}`;
      return c?.paid === "700000";
    }, "refund claimed");
    expect((await balance(st.vault)) - vaultBefore).toBeGreaterThanOrEqual(700_000n);
    expect((await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!.n).toBe(
      quotesBefore + 1,
    );
    // The tenant policy (private runtimes only) leaves nothing else eligible for this work.
    const n = await P.call("POST", "/v2/intents/normalize", {
      token: st.agentToken,
      body: { ...intent(), serviceVersionId: undefined },
    });
    expect(n.body.eligible.map((e: { serviceVersionId: string }) => e.serviceVersionId)).toEqual([
      st.sv.svId,
    ]);
  });
});
