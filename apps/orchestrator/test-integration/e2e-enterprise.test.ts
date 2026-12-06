import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ServiceManifestV2 } from "@fedora/schemas";
import type { Hex } from "viem";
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
import type { Stack } from "../../api/test-integration/harness.ts";
import { onboardProvider, type Platform, startPlatform } from "./platform.ts";

/**
 * Step 13 exit gate (docs/PLAN-v2-platform.md; ADR-015), on a private chain:
 *   E-01  a private service and another tenant's evidence are invisible across tenants: every read,
 *         listing, count, quote, mandate and export answers exactly as for something that does not exist
 *   E-03  private evidence cannot be exported to a public endpoint, nor to any destination the tenant
 *         policy does not list; an approved tenant-private destination receives a hash-verified bundle
 *   plus  tenant policy allowlists on quotes and mandates; roles with separation of duties
 */
let P: Platform;
let s: Stack;
const PRICE = "300000";
const secAdmin = privateKeyToAccount(generatePrivateKey());
const finance = privateKeyToAccount(generatePrivateKey());
const auditor = privateKeyToAccount(generatePrivateKey());
const operator = privateKeyToAccount(generatePrivateKey());

const st = {} as {
  providerToken: string;
  providerId: string;
  providerOrgId: string;
  sp: { principalId: string; clientSecret: string };
  pub: { svcId: string; svId: string; svHash: Hex };
  priv: { svcId: string; svId: string; svHash: Hex };
  a: { orgId: string; ownerToken: string; agentToken: string; mandateId: Hex };
  b: { orgId: string; ownerToken: string; agentToken: string };
  tokens: Record<"sec" | "finance" | "auditor" | "operator", string>;
  jobId: Hex;
};

// A tenant-controlled evidence receiver (http on 127.0.0.1, allowed by EXPORT_ALLOW_LOCAL_HTTP in tests).
let receiver: Server;
let receiverUrl: string;
const received: { body: Buffer; digest: string | undefined }[] = [];

async function publish(slug: string, visibility: "public" | "private") {
  const d = COMPUTE_REPLAY_V1;
  const profile = profileRefOf(d);
  const svc = await P.call("POST", "/v2/services", {
    token: st.providerToken,
    body: { slug, categoryId: "compute.batch", visibility },
  });
  expect(svc.status, JSON.stringify(svc.body)).toBe(201);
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
    limits: { maxRuntimeSeconds: 60, maxConcurrency: 4 },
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
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  const q = await P.call(
    "POST",
    `/v2/service-versions/${v.body.id}/qualifications?profileId=${profile.id}`,
    { token: st.providerToken },
  );
  expect(q.status, `qual request ${JSON.stringify(q.body)}`).toBeLessThan(300);
  const rec = await P.call("POST", `/v2/qualifications/${q.body.id}/result`, {
    token: P.platformToken,
    body: {
      status: "QUALIFIED",
      profile,
      goldSetHash: d.qualification.goldSetHash,
      report: { cases: 14, repeats: 2, trials: 28, validDeliveries: 28 },
    },
  });
  expect(rec.status, `qual result ${JSON.stringify(rec.body)}`).toBe(200);
  const pub = await P.call("POST", `/v2/service-versions/${v.body.id}/publish`, {
    token: st.providerToken,
  });
  expect(pub.body.hireable, JSON.stringify(pub.body)).toBe(true);
  return {
    svcId: svc.body.id as string,
    svId: v.body.id as string,
    svHash: v.body.serviceVersionHash as Hex,
  };
}

async function customer(owner: "ownerA" | "ownerB", name: string) {
  const ownerToken = await P.signIn(s.accounts[owner]);
  const org = await P.call("POST", "/v1/organizations", {
    token: ownerToken,
    body: { name, kind: "customer" },
  });
  const agent = await P.servicePrincipal(ownerToken, [
    "quotes:create",
    "quotes:read",
    "jobs:prepare",
    "jobs:fund",
    "jobs:read",
  ]);
  return { orgId: org.body.id as string, ownerToken, agentToken: agent.token };
}

const intent = (svId: string, dataClass: "public", mandateId: Hex) => ({
  type: "fedora.intent",
  schemaVersion: "2.0",
  categoryId: "compute.batch",
  requiredCapabilities: ["compute.aggregate"],
  serviceVersionId: svId,
  input: SALES_BY_REGION,
  dataClass,
  maxTotalBaseUnits: "700000",
  maxDurationSeconds: 900,
  mandateId,
});

/** The same answer as for a resource that does not exist, apart from the request id. */
const sameAsMissing = (a: { status: number; body: any }, b: { status: number; body: any }) => {
  expect(a.status).toBe(b.status);
  expect({ ...a.body, requestId: null }).toEqual({ ...b.body, requestId: null });
};

beforeAll(async () => {
  receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      received.push({
        body: Buffer.concat(chunks),
        digest: req.headers["x-fedora-bundle-sha256"] as string | undefined,
      });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as { port: number }).port}`;

  P = await startPlatform({ env: { EXPORT_ALLOW_LOCAL_HTTP: "1" } });
  s = P.s;
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  const [pr] = await s.sql<
    { id: string; org_id: string }[]
  >`SELECT id, org_id FROM providers LIMIT 1`;
  st.providerId = pr!.id;
  st.providerOrgId = pr!.org_id;
  st.pub = await publish("public-compute", "public");
  st.priv = await publish("private-compute", "private");
  const a = await customer("ownerA", "Tenant A");
  const b = await customer("ownerB", "Tenant B");
  st.b = b;
  // Only tenant A is granted the private service.
  const g = await P.call("POST", `/v2/services/${st.priv.svcId}/access/grant`, {
    token: st.providerToken,
    body: { orgId: a.orgId },
  });
  expect(g.status, JSON.stringify(g.body)).toBe(200);
  const prep = await P.call("POST", "/v1/mandates/prepare", {
    token: a.ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: Math.floor(Date.now() / 1000) + 7 * 86_400,
      maxJobDuration: 900,
      totalCap: "10000000",
      dailyCap: "10000000",
      perJobCap: "700000",
      depositBaseUnits: "10000000",
      allowedServiceVersionIds: [st.priv.svId, st.pub.svId],
    },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(201);
  for (const tx of prep.body.transactions) await s.send("ownerA", tx);
  await P.call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: a.ownerToken });
  st.a = { ...a, mandateId: prep.body.mandateId };
  st.sp = await P.servicePrincipal(st.providerToken, ["provider:jobs", "provider:quotes:sign"]);
  // Tenant A's staff: each signs in once, then the owner assigns roles.
  st.tokens = {
    sec: await P.signIn(secAdmin),
    finance: await P.signIn(finance),
    auditor: await P.signIn(auditor),
    operator: await P.signIn(operator),
  };
  for (const [w, role] of [
    [secAdmin, "security_admin"],
    [finance, "finance_approver"],
    [auditor, "auditor"],
  ] as const) {
    const r = await P.call("PUT", "/v2/members", {
      token: st.a.ownerToken,
      body: { address: w.address, role },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe("INVITED");
    const token =
      st.tokens[
        role === "security_admin" ? "sec" : role === "finance_approver" ? "finance" : "auditor"
      ];
    // Nothing is granted until the invited human accepts.
    expect((await P.call("GET", "/v2/members", { token })).status).toBe(403);
    const acc = await P.call("POST", `/v2/invitations/${r.body.invitationId}/accept`, {
      token,
      body: {},
    });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
  }
}, 300_000);

afterAll(async () => {
  await P?.stop();
  await new Promise((r) => receiver?.close(r));
});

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
    quotes: { serviceVersions: { [st.priv.svHash]: PRICE, [st.pub.svHash]: PRICE } },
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

describe("E-01: a private service is invisible to tenants without access", () => {
  const missing = "sv_01JZZZZZZZZZZZZZZZZZZZZZZZ";

  it("tenant A, granted access, sees and buys it; the job settles", async () => {
    const list = await P.call("GET", "/v2/services?categoryId=compute.batch", {
      token: st.a.agentToken,
    });
    expect(list.body.data.map((x: { serviceVersionId: string }) => x.serviceVersionId)).toContain(
      st.priv.svId,
    );
    const q = await P.call("POST", "/v2/quotes", {
      token: st.a.agentToken,
      body: intent(st.priv.svId, "public", st.a.mandateId),
    });
    expect(q.status, JSON.stringify(q.body)).toBe(202);
    const w = worker();
    await w.signPendingQuotes();
    const prep = await P.call("POST", "/v2/jobs/prepare", {
      token: st.a.agentToken,
      body: { quoteId: q.body.quoteId, mandateId: st.a.mandateId },
    });
    const txHash = await s.send("agentA", prep.body.transaction);
    await P.call("POST", `/v2/jobs/${q.body.jobId}/fund`, {
      token: st.a.agentToken,
      body: { txHash },
    });
    st.jobId = q.body.jobId;
    await P.pumpUntil(async () => {
      await w.pollOnce();
      const [j] = await s.sql<
        { status: string }[]
      >`SELECT status FROM jobs WHERE job_id = ${st.jobId}`;
      return j?.status === "COMPLETED";
    }, "private job settled");
  });

  it("tenant B: not listed, not counted, not readable, not quotable, not approvable: exactly like nothing", async () => {
    const t = st.b.agentToken;
    const list = await P.call("GET", "/v2/services?categoryId=compute.batch", { token: t });
    const ids = list.body.data.map((x: { serviceVersionId: string }) => x.serviceVersionId);
    expect(ids).toContain(st.pub.svId);
    expect(ids).not.toContain(st.priv.svId);
    const catsB = await P.call("GET", "/v2/categories", { token: t });
    const catsA = await P.call("GET", "/v2/categories", { token: st.a.agentToken });
    const count = (r: any) =>
      r.body.data.find((c: { categoryId: string }) => c.categoryId === "compute.batch")
        .hireableServiceVersions;
    expect(count(catsA) - count(catsB)).toBe(1);
    sameAsMissing(
      await P.call("GET", `/v2/service-versions/${st.priv.svId}`, { token: t }),
      await P.call("GET", `/v2/service-versions/${missing}`, { token: t }),
    );
    const bMandate = `0x${"0b".repeat(32)}` as Hex;
    const quoteResult = async (sv: string) => {
      const r = await P.call("POST", "/v2/intents/normalize", {
        token: t,
        body: intent(sv, "public", bMandate),
      });
      return {
        status: r.status,
        body: { ...r.body, excluded: r.body.excluded?.map((x: any) => x.reasons) },
      };
    };
    sameAsMissing(await quoteResult(st.priv.svId), await quoteResult(missing));
    const mandateFor = (sv: string) =>
      P.call("POST", "/v1/mandates/prepare", {
        token: st.b.ownerToken,
        body: {
          ownerAddress: s.accounts.ownerB.address,
          agentAddress: s.accounts.agentA.address,
          validUntil: Math.floor(Date.now() / 1000) + 86_400,
          maxJobDuration: 900,
          totalCap: "1000000",
          dailyCap: "1000000",
          perJobCap: "700000",
          allowedServiceVersionIds: [sv],
        },
      });
    const [m1, m2] = [await mandateFor(st.priv.svId), await mandateFor(missing)];
    expect(m1.status).toBe(m2.status);
    expect(m1.body.details.reasons).toEqual(m2.body.details.reasons);
  });

  it("tenant B cannot read tenant A's job, receipt, evidence or export it (same as a missing job)", async () => {
    const other = `0x${"ab".repeat(32)}`;
    for (const path of [`/v2/jobs/JOB`, `/v2/jobs/JOB/receipt`, `/v2/jobs/JOB/artifacts`]) {
      sameAsMissing(
        await P.call("GET", path.replace("JOB", st.jobId), { token: st.b.ownerToken }),
        await P.call("GET", path.replace("JOB", other), { token: st.b.ownerToken }),
      );
    }
  });

  it("revoking the grant hides it from tenant A too", async () => {
    await P.call("POST", `/v2/services/${st.priv.svcId}/access/revoke`, {
      token: st.providerToken,
      body: { orgId: st.a.orgId },
    });
    const r = await P.call("GET", `/v2/service-versions/${st.priv.svId}`, {
      token: st.a.agentToken,
    });
    expect(r.status).toBe(404);
    await P.call("POST", `/v2/services/${st.priv.svcId}/access/grant`, {
      token: st.providerToken,
      body: { orgId: st.a.orgId },
    });
  });
});

describe("E-03: private evidence never goes to a public endpoint", () => {
  it("a policy that would send non-public evidence to a public destination is refused", async () => {
    const r = await P.call("PUT", "/v2/policy", {
      token: st.tokens.sec,
      body: {
        type: "fedora.tenant-policy",
        schemaVersion: "1.0",
        exportDestinations: [
          {
            origin: "https://public-bucket.example",
            classification: "public",
            maxDataClass: "internal",
          },
        ],
      },
    });
    expect(r.status).toBe(400);
  });

  it("a private service's evidence (internal): blocked to a public or unlisted endpoint, delivered to the tenant-private one", async () => {
    const pol = await P.call("PUT", "/v2/policy", {
      token: st.tokens.sec,
      body: {
        type: "fedora.tenant-policy",
        schemaVersion: "1.0",
        exportDestinations: [
          {
            origin: "https://public-bucket.example",
            classification: "public",
            maxDataClass: "public",
          },
          { origin: receiverUrl, classification: "tenant-private", maxDataClass: "internal" },
        ],
      },
    });
    expect(pol.status, JSON.stringify(pol.body)).toBe(200);
    const exp = (destination: string) =>
      P.call("POST", `/v2/jobs/${st.jobId}/evidence/exports`, {
        token: st.tokens.auditor,
        body: { destination },
      });
    const pub = await exp("https://public-bucket.example/fedora");
    expect(pub.status).toBe(403);
    expect(pub.body.details.reasons).toEqual(["PRIVATE_EVIDENCE_TO_PUBLIC_ENDPOINT"]);
    const unlisted = await exp("https://attacker.example/x");
    expect(unlisted.body.details.reasons).toEqual(["DESTINATION_NOT_APPROVED"]);
    expect(received).toHaveLength(0);

    const ok = await exp(`${receiverUrl}/evidence`);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(received).toHaveLength(1);
    const got = received[0]!;
    const digest = `sha256:${createHash("sha256").update(got.body).digest("hex")}`;
    expect(got.digest).toBe(digest);
    expect(ok.body.bundleSha256).toBe(digest);
    const bundle = JSON.parse(got.body.toString("utf8"));
    expect(bundle).toMatchObject({ jobId: st.jobId, dataClass: "internal" });
    for (const f of bundle.files)
      expect(
        `sha256:${createHash("sha256").update(Buffer.from(f.base64, "base64")).digest("hex")}`,
      ).toBe(f.sha256);
    const rows = await s.sql<{ decision: string; reason: string | null }[]>`
      SELECT decision, reason FROM evidence_exports ORDER BY created_at`;
    expect(rows.map((r) => [r.decision, r.reason])).toEqual([
      ["BLOCKED", "PRIVATE_EVIDENCE_TO_PUBLIC_ENDPOINT"],
      ["BLOCKED", "DESTINATION_NOT_APPROVED"],
      ["DELIVERED", null],
    ]);
  });

  it("another tenant cannot export it at all (NOT_FOUND)", async () => {
    const r = await P.call("POST", `/v2/jobs/${st.jobId}/evidence/exports`, {
      token: st.b.ownerToken,
      body: { destination: `${receiverUrl}/x` },
    });
    expect(r.status).toBe(404);
  });
});

describe("tenant policy allowlists apply to quotes and mandates", () => {
  it("a category or provider outside the allowlist is refused before any quote", async () => {
    const quotes = async () =>
      (await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!.n;
    const before = await quotes();
    await P.call("PUT", "/v2/policy", {
      token: st.tokens.sec,
      body: {
        type: "fedora.tenant-policy",
        schemaVersion: "1.0",
        allowedCategories: ["data.transform"],
        exportDestinations: [],
      },
    });
    const r1 = await P.call("POST", "/v2/quotes", {
      token: st.a.agentToken,
      body: intent(st.pub.svId, "public", st.a.mandateId),
    });
    expect(r1.status).toBe(403);
    expect(r1.body.details.reasons).toEqual(["TENANT_POLICY_CATEGORY"]);
    await P.call("PUT", "/v2/policy", {
      token: st.tokens.sec,
      body: {
        type: "fedora.tenant-policy",
        schemaVersion: "1.0",
        allowedProviderOrgIds: ["org_someoneelse"],
        exportDestinations: [],
      },
    });
    const r2 = await P.call("POST", "/v2/quotes", {
      token: st.a.agentToken,
      body: intent(st.pub.svId, "public", st.a.mandateId),
    });
    expect(r2.status).toBe(403);
    expect(JSON.stringify(r2.body.details)).toContain("TENANT_POLICY_PROVIDER");
    expect(await quotes()).toBe(before);
    const history = await s.sql<{ version: number }[]>`
      SELECT version FROM tenant_policy_versions WHERE org_id = ${st.a.orgId} ORDER BY version`;
    expect(history.map((h) => h.version)).toEqual([1, 2, 3]);
    await P.call("PUT", "/v2/policy", {
      token: st.tokens.sec,
      body: { type: "fedora.tenant-policy", schemaVersion: "1.0", exportDestinations: [] },
    });
  });
});

describe("roles: separation of duties", () => {
  const mandateBody = () => ({
    ownerAddress: s.accounts.ownerA.address,
    agentAddress: s.accounts.agentA.address,
    validUntil: Math.floor(Date.now() / 1000) + 86_400,
    maxJobDuration: 900,
    totalCap: "1000000",
    dailyCap: "1000000",
    perJobCap: "700000",
    allowedServiceVersionIds: [st.pub.svId],
  });

  it("a security admin manages policy and members but cannot approve spending or escalate", async () => {
    const m = await P.call("POST", "/v1/mandates/prepare", {
      token: st.tokens.sec,
      body: mandateBody(),
    });
    expect(m.status).toBe(403);
    const grantFinance = await P.call("PUT", "/v2/members", {
      token: st.tokens.sec,
      body: { address: operator.address, role: "finance_approver" },
    });
    expect(grantFinance.status).toBe(403);
    expect(grantFinance.body.details.reasons).toEqual(["SEPARATION_OF_DUTIES"]);
    const self = await P.call("PUT", "/v2/members", {
      token: st.tokens.sec,
      body: { address: secAdmin.address, role: "owner" },
    });
    expect(self.body.details.reasons).toEqual(["SELF_ASSIGNMENT"]);
    const op = await P.call("PUT", "/v2/members", {
      token: st.tokens.sec,
      body: { address: operator.address, role: "operator" },
    });
    expect(op.status, JSON.stringify(op.body)).toBe(200);
    // Another human cannot accept someone else's invitation.
    const stolen = await P.call("POST", `/v2/invitations/${op.body.invitationId}/accept`, {
      token: st.tokens.auditor,
      body: {},
    });
    expect(stolen.status).toBe(404);
    const acc = await P.call("POST", `/v2/invitations/${op.body.invitationId}/accept`, {
      token: st.tokens.operator,
      body: {},
    });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    const sp = await P.call("POST", "/v1/principals", {
      token: st.tokens.sec,
      body: { name: "escalate", scopes: ["jobs:fund"] },
    });
    expect(sp.status).toBe(400);
  });

  it("a finance approver authorizes spending but cannot change policy or members", async () => {
    expect(
      (
        await P.call("POST", "/v1/mandates/prepare", {
          token: st.tokens.finance,
          body: mandateBody(),
        })
      ).status,
    ).not.toBe(403);
    expect(
      (
        await P.call("PUT", "/v2/policy", {
          token: st.tokens.finance,
          body: { type: "fedora.tenant-policy", schemaVersion: "1.0", exportDestinations: [] },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await P.call("PUT", "/v2/members", {
          token: st.tokens.finance,
          body: { address: operator.address, role: "reviewer" },
        })
      ).status,
    ).toBe(403);
  });

  it("an auditor reads and exports under policy but cannot buy; an operator buys but cannot export", async () => {
    expect(
      (
        await P.call("POST", "/v2/quotes", {
          token: st.tokens.auditor,
          body: intent(st.pub.svId, "public", st.a.mandateId),
        })
      ).status,
    ).toBe(403);
    expect((await P.call("GET", "/v2/members", { token: st.tokens.auditor })).status).toBe(200);
    const exp = await P.call("POST", `/v2/jobs/${st.jobId}/evidence/exports`, {
      token: st.tokens.operator,
      body: { destination: `${receiverUrl}/x` },
    });
    expect(exp.status).toBe(403);
  });

  it("an invitation lapses when its sender loses the right to grant the role", async () => {
    const newcomer = privateKeyToAccount(generatePrivateKey());
    const newcomerToken = await P.signIn(newcomer);
    const inv = await P.call("PUT", "/v2/members", {
      token: st.tokens.sec,
      body: { address: newcomer.address, role: "reviewer" },
    });
    expect(inv.body.status).toBe("INVITED");
    // The owner demotes the security admin who sent it.
    const demote = await P.call("PUT", "/v2/members", {
      token: st.a.ownerToken,
      body: { address: secAdmin.address, role: "reviewer" },
    });
    expect(demote.body.status).toBe("ROLE_CHANGED");
    const acc = await P.call("POST", `/v2/invitations/${inv.body.invitationId}/accept`, {
      token: newcomerToken,
      body: {},
    });
    expect(acc.status).toBe(409);
    expect((await P.call("GET", "/v2/members", { token: newcomerToken })).status).toBe(403);
    // Restore for the remaining tests.
    await P.call("PUT", "/v2/members", {
      token: st.a.ownerToken,
      body: { address: secAdmin.address, role: "security_admin" },
    });
  });

  it("the last owner cannot be demoted, and only an owner touches money roles", async () => {
    const [ownerRow] = await s.sql<{ principal_id: string }[]>`
      SELECT principal_id FROM memberships WHERE org_id = ${st.a.orgId} AND role = 'owner'`;
    const r = await P.call("DELETE", `/v2/members/${ownerRow!.principal_id}`, {
      token: st.tokens.sec,
    });
    expect(r.status).toBe(403); // an owner's removal is a money-role change: owner only
    const audits = await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_events WHERE org_id = ${st.a.orgId}
         AND action IN ('member.invited', 'member.invitation_accepted')`;
    expect(audits[0]!.n).toBeGreaterThanOrEqual(4);
  });
});
