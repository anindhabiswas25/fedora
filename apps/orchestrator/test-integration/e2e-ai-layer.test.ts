import path from "node:path";
import { createBuyerClient } from "@fedora/buyer-sdk";
import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ProfileVersionDocument, ServiceManifestV2 } from "@fedora/schemas";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COMPUTE_REPLAY_V1,
  outputsOf,
  runComputation,
} from "../../../categories/compute-batch/src/index.ts";
import { RESEARCH_SOURCE_V1 } from "../../../categories/research-report/src/index.ts";
import {
  type AgentPolicyV2,
  createBuyerAgentV2,
  DEFAULT_PLANNER_MODEL,
  type FundingSigner,
  modelPlanner,
  recordedModel,
} from "../../../packages/agent/src/index.ts";
import { PLANNER_CATEGORIES, WORKSPACE } from "../../../packages/agent/test/v2-workspace.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import { FORBIDDEN_TOOLS, MCP_TOOLS } from "../../mcp/src/index.ts";
import { onboardProvider, type Platform, startPlatform } from "./platform.ts";

/**
 * Step 10 exit gate (docs/PLAN-v2-platform.md), on a private chain:
 *   - buyer agent v2: a natural-language request, planned by the recorded real model (no live call), is
 *     bought end to end through the unchanged money layer and reported from the receipt
 *   - a review-only category gets the policy's reviewer, and spending above the auto-fund limit waits for
 *     a human
 *   - MCP adapter over real stdio: the tools follow the principal's scopes; there is no fund_job, shell or
 *     fetch tool; prepare_job returns an unsigned transaction; evidence is labelled untrusted
 */
let P: Platform;
let s: Stack;
const PRICE = "300000";
const ROOT = path.join(import.meta.dirname, "../../..");
const reviewer = privateKeyToAccount(generatePrivateKey());
const RUBRIC = "Accept only if every material claim is supported by its excerpt.";
const model = recordedModel({
  dir: path.join(ROOT, "packages/agent/test/recordings/planner-v2"),
  model: DEFAULT_PLANNER_MODEL,
});

const st = {} as {
  providerToken: string;
  providerId: string;
  ownerToken: string;
  agent: { principalId: string; clientSecret: string; token: string };
  readOnly: { token: string };
  mandateId: Hex;
  vault: Address;
  sp: { principalId: string; clientSecret: string };
  compute: { svId: string; svHash: Hex };
  research: { svId: string; svHash: Hex };
  boughtJob: Hex;
};

async function publish(
  slug: string,
  categoryId: string,
  caps: string[],
  d: ProfileVersionDocument,
  riskTier: "low" | "supervised",
) {
  const profile = profileRefOf(d);
  const svc = await P.call("POST", "/v2/services", {
    token: st.providerToken,
    body: { slug, categoryId },
  });
  const m: ServiceManifestV2 = {
    type: "fedora.service-manifest",
    schemaVersion: "2.0",
    serviceId: svc.body.id,
    version: "1.0.0",
    providerId: st.providerId,
    categoryId,
    capabilities: caps,
    profiles: [profile],
    inputSchemaRef: d.schemas.input,
    outputSchemaRef: d.schemas.output,
    runtime: { tier: "external", endpoint: `${P.origin}/jobs` },
    riskTier,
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
  const n = d.qualification.minCases;
  await P.call("POST", `/v2/qualifications/${q.body.id}/result`, {
    token: P.platformToken,
    body: {
      status: "QUALIFIED",
      profile,
      goldSetHash: d.qualification.goldSetHash,
      report: { cases: n, repeats: 2, trials: n * 2, validDeliveries: n * 2 },
    },
  });
  const pub = await P.call("POST", `/v2/service-versions/${v.body.id}/publish`, {
    token: st.providerToken,
  });
  expect(pub.body.hireable, JSON.stringify(pub.body)).toBe(true);
  return { svId: v.body.id as string, svHash: v.body.serviceVersionHash as Hex };
}

/** An honest compute provider (TypeScript), signing quotes and delivering from the platform loop. */
const computeWorker = () =>
  createProvider({
    apiUrl: P.baseUrl,
    principalId: st.sp.principalId,
    clientSecret: st.sp.clientSecret,
    privateKey: s.accounts.providerP.privateKey,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
    apiVersion: "2.0",
    quotes: { serviceVersions: { [st.compute.svHash]: PRICE, [st.research.svHash]: PRICE } },
    handler: async (job) => {
      const res = runComputation(job.agreement.input as never);
      return {
        files: {
          "results.json": {
            bytes: new TextEncoder().encode(canonicalize(res)),
            mediaType: "application/json" as const,
          },
        },
        summary: {
          computation: res.computation,
          inputRows: res.inputRows,
          outputs: outputsOf(res),
        } as never,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        outputFile: "results.json",
      };
    },
  });

/** The agent's wallet, behind a signer that only sends a prepared fundJob it was told to expect. */
const signer: FundingSigner = {
  async fund(tx) {
    if (!tx.expect) return { ok: false, reasons: ["NO_EXPECTED_QUOTE"] };
    const txHash = await s.send("agentA", {
      chainId: tx.chainId,
      to: tx.to,
      data: tx.data,
      value: tx.value,
    } as never);
    return { ok: true, txHash, jobId: tx.expect.jobId as Hex, totalBaseUnits: "0" };
  },
};

const policy = (over: Partial<AgentPolicyV2> = {}): AgentPolicyV2 => ({
  chainId: 31337,
  vault: st.vault,
  mandateId: st.mandateId,
  maxPerJobBaseUnits: 700_000n,
  autoFundMaxBaseUnits: 700_000n,
  evaluator: s.accounts.evaluator.address,
  reviewer: { address: reviewer.address, rubric: RUBRIC },
  maxDurationSeconds: 900,
  ...over,
});

const agentFor = (p: AgentPolicyV2, onWait?: () => Promise<void>) =>
  createBuyerAgentV2({
    client: createBuyerClient({ apiUrl: P.baseUrl, token: st.agent.token }),
    planner: modelPlanner(model),
    signer,
    policy: p,
    workspace: WORKSPACE,
    categories: PLANNER_CATEGORIES,
    maxWaitMs: 120_000,
    ...(onWait ? { onWait } : {}),
  });

beforeAll(async () => {
  P = await startPlatform();
  s = P.s;
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  st.providerId = (await s.sql<{ id: string }[]>`SELECT id FROM providers LIMIT 1`)[0]!.id;
  st.compute = await publish(
    "ref-compute",
    "compute.batch",
    ["compute.statistics", "compute.aggregate"],
    COMPUTE_REPLAY_V1,
    "low",
  );
  st.research = await publish(
    "ref-research",
    "research.report",
    ["research.report"],
    RESEARCH_SOURCE_V1,
    "supervised",
  );
  await P.signIn(reviewer);
  st.ownerToken = await P.signIn(s.accounts.ownerA);
  await P.call("POST", "/v1/organizations", {
    token: st.ownerToken,
    body: { name: "Customer", kind: "customer" },
  });
  const prep = await P.call("POST", "/v1/mandates/prepare", {
    token: st.ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: Math.floor(Date.now() / 1000) + 7 * 86_400,
      maxJobDuration: 900,
      totalCap: "5000000",
      dailyCap: "5000000",
      perJobCap: "700000",
      depositBaseUnits: "5000000",
      allowedServiceVersionIds: [st.compute.svId, st.research.svId],
      reviewers: [reviewer.address],
    },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(201);
  for (const tx of prep.body.transactions) await s.send("ownerA", tx);
  await P.call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: st.ownerToken });
  st.mandateId = prep.body.mandateId;
  st.vault = (await s.sql<{ vault: string }[]>`SELECT vault FROM mandates LIMIT 1`)[0]!
    .vault as Address;
  st.agent = await P.servicePrincipal(st.ownerToken, [
    "quotes:create",
    "quotes:read",
    "jobs:prepare",
    "jobs:fund",
    "jobs:read",
  ]);
  st.readOnly = await P.servicePrincipal(st.ownerToken, ["jobs:read"]);
  st.sp = await P.servicePrincipal(st.providerToken, ["provider:jobs", "provider:quotes:sign"]);
}, 240_000);

afterAll(async () => {
  await P?.stop();
});

describe("buyer agent v2 buys from a natural-language request (recorded model, no live call)", () => {
  it("plans compute.batch, quotes, checks the agreement, funds once and reports from the receipt", async () => {
    const worker = computeWorker();
    const bg = P.runInBackground(async () => {
      await worker.signPendingQuotes();
      await worker.pollOnce();
    });
    try {
      const out = await agentFor(policy(), () => new Promise((r) => setTimeout(r, 200))).run(
        "Please total our Q4 sales per region. Budget 0.7 tUSD8.",
      );
      expect(out.status, JSON.stringify(out)).toBe("COMPLETED");
      if (out.status !== "COMPLETED") return;
      expect(out.steps).toEqual([
        "planned",
        "policy",
        "normalized",
        "quoted",
        "agreement-checked",
        "funded",
        "reported",
      ]);
      expect(out.report).toMatchObject({
        categoryId: "compute.batch",
        settlementPath: "ACCEPTED",
        deliveryVerdict: "ACCEPT",
        total: "0.7",
      });
      expect(out.report.subjectOutcome).toMatchObject({ computation: "group-sum-v1" });
      // Settled with all three parties allocated; the keeper then pays each claim.
      expect(out.report.claims.map((c) => c.role).sort()).toEqual([
        "evaluator",
        "platform",
        "provider",
      ]);
      await P.pumpUntil(async () => {
        const [r] = await s.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
           WHERE j.job_id = ${out.report.jobId} AND c.paid = c.credited AND c.credited > 0`;
        return r?.n === 3;
      }, "claims paid");
      expect(out.planner.model).toBe(DEFAULT_PLANNER_MODEL);
      expect(model.liveCalls().calls).toBe(0);
      st.boughtJob = out.report.jobId;
    } finally {
      await bg.stop();
    }
    expect(bg.errors).toEqual([]);
  });

  it("a review-only category is quoted with the policy's reviewer; above the auto-fund limit it waits for a human", async () => {
    const worker = computeWorker();
    const bg = P.runInBackground(() => worker.signPendingQuotes());
    try {
      const out = await agentFor(policy({ autoFundMaxBaseUnits: 0n })).run(
        "Why did Northwind Harbor's container throughput change last year? I need a report with sources.",
      );
      expect(out, JSON.stringify(out)).toMatchObject({ status: "NEEDS_HUMAN", kind: "approval" });
      expect(out.steps).toContain("agreement-checked");
      if (out.status !== "NEEDS_HUMAN" || out.kind !== "approval") return;
      const q = await P.call("GET", `/v2/quotes/${out.quote.quoteId}`, { token: st.agent.token });
      expect(q.body.agreement.evaluator.toLowerCase()).toBe(reviewer.address.toLowerCase());
      expect(q.body.agreement.review).toMatchObject({ rubric: RUBRIC });
      // Nothing was funded.
      const [job] = await s.sql`SELECT 1 FROM jobs WHERE job_id = ${out.quote.jobId}`;
      expect(job).toBeUndefined();
    } finally {
      await bg.stop();
    }
  });
});

async function mcpClient(token: string) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(ROOT, "apps/mcp/src/main.ts")],
    env: { PATH: process.env.PATH ?? "", FEDORA_API: P.baseUrl, FEDORA_TOKEN: token },
    stderr: "pipe",
  });
  const client = new Client({ name: "fedora-e2e", version: "0.0.0" });
  await client.connect(transport);
  return client;
}
const body = (r: any) => JSON.parse(r.content[0].text);

describe("MCP adapter over stdio", () => {
  it("offers exactly the scoped buyer tools: never fund_job, shell or fetch", async () => {
    const c = await mcpClient(st.agent.token);
    try {
      const names = (await c.listTools()).tools.map((t) => t.name).sort();
      expect(names).toEqual(Object.keys(MCP_TOOLS).sort());
      for (const f of FORBIDDEN_TOOLS) expect(names).not.toContain(f);
      const r = await c.callTool({ name: "fund_job", arguments: { quoteId: "quote_x" } });
      expect(r.isError).toBe(true);
    } finally {
      await c.close();
    }
    const ro = await mcpClient(st.readOnly.token);
    try {
      const names = (await ro.listTools()).tools.map((t) => t.name).sort();
      expect(names).toEqual(["get_evidence", "get_job", "get_receipt"]);
    } finally {
      await ro.close();
    }
  });

  it("discovers, quotes, checks authority and prepares an UNSIGNED funding transaction", async () => {
    const worker = computeWorker();
    const c = await mcpClient(st.agent.token);
    try {
      const cats = body(await c.callTool({ name: "discover_services", arguments: {} }));
      expect(cats.data.map((x: { categoryId: string }) => x.categoryId)).toContain("compute.batch");
      const ws = WORKSPACE.find((w) => w.ref === "q4-sales-totals")!;
      const quote = body(
        await c.callTool({
          name: "request_quote",
          arguments: {
            intent: {
              type: "fedora.intent",
              schemaVersion: "2.0",
              categoryId: "compute.batch",
              requiredCapabilities: ["compute.aggregate"],
              input: ws.input,
              dataClass: "public",
              maxTotalBaseUnits: "700000",
              maxDurationSeconds: 900,
              mandateId: st.mandateId,
            },
          },
        }),
      );
      expect(quote.quoteId).toMatch(/^quote_/);
      await worker.signPendingQuotes();
      const auth = body(
        await c.callTool({ name: "check_authority", arguments: { quoteId: quote.quoteId } }),
      );
      expect(auth).toMatchObject({ ok: true, problems: [], mandateId: st.mandateId });
      const prep = body(
        await c.callTool({
          name: "prepare_job",
          arguments: { quoteId: quote.quoteId, mandateId: st.mandateId },
        }),
      );
      expect(prep.signed).toBe(false);
      expect(prep.transaction.to.toLowerCase()).toBe(st.vault.toLowerCase());
      const approval = body(
        await c.callTool({
          name: "request_approval",
          arguments: { quoteId: quote.quoteId, reason: "first purchase from this provider" },
        }),
      );
      expect(approval.status).toBe("PENDING_HUMAN");
      // Nothing was sent: the job does not exist on chain.
      const [job] = await s.sql`SELECT 1 FROM jobs WHERE job_id = ${quote.jobId}`;
      expect(job).toBeUndefined();
      // The API's own refusals come back as tool errors.
      const bad = await c.callTool({
        name: "prepare_job",
        arguments: { quoteId: quote.quoteId, mandateId: `0x${"00".repeat(32)}` },
      });
      expect(bad.isError).toBe(true);
      expect(body(bad).error.code).not.toBe("API_ERROR");
    } finally {
      await c.close();
    }
  });

  it("reads the bought job's receipt and evidence, labelled untrusted and hash-verified", async () => {
    const c = await mcpClient(st.readOnly.token);
    try {
      const r = body(await c.callTool({ name: "get_receipt", arguments: { jobId: st.boughtJob } }));
      expect(r.outcome.settlementPath).toBe("ACCEPTED");
      const e = body(
        await c.callTool({ name: "get_evidence", arguments: { jobId: st.boughtJob } }),
      );
      expect(e.trust, JSON.stringify(e)).toBe("UNTRUSTED_PROVIDER_CONTENT");
      expect(e.files).toEqual([expect.objectContaining({ name: "results.json", verified: true })]);
    } finally {
      await c.close();
    }
  });
});
