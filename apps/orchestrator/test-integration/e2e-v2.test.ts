import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { serviceVersionHash } from "@fedora/qday";
import type { Intent, ServiceManifestV2 } from "@fedora/schemas";
import { type Address, erc20Abi, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_REPLAY_V1 } from "../../../categories/software-api/src/index.ts";
import { CATEGORY_CATALOG } from "../../../packages/catalog/src/index.ts";
import { isHireableStatus } from "../../../packages/domain/src/index.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { API_SUITE_V1, suiteHash } from "../../../packages/profiles/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import { referenceHandlerV2 } from "../../../providers/reference-api/src/index.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import { runCli } from "../../cli/src/main.ts";
import { onboardProvider, type Platform, setupCustomer, startPlatform } from "./platform.ts";

/** Categories the reviewed catalog seeds as hireable (from their own evidence), sorted. */
const SEEDED_HIREABLE = CATEGORY_CATALOG.filter((e) => isHireableStatus(e.initialStatus))
  .map((e) => e.definition.categoryId)
  .sort();

/**
 * Step 5 exit gate (docs/PLAN-v2-platform.md): a v2 job of the first reference category, end to end on a
 * private Anvil chain, through the generic pipeline: intent → normalized quote (AgreementV2 pinning the
 * exact profile version) → provider signature → fundJob → confirmed dispatch → provider SDK v2 → v2 evidence
 * → evaluator plugin path (evaluateWithProfile + signVerdictV2) → settle → claims → v2 receipt.
 * Also G-04 (pinned versions survive new registrations), G-05 (assurance requirement), G-06 (data scope
 * denied before any transmission), and isolation of v1 and v2 queues and views.
 */
let P: Platform;
let s: Stack;
const PROFILE = profileRefOf(API_REPLAY_V1);
const PRICE = "1600000";

const st = {} as {
  providerToken: string;
  providerId: string;
  serviceId: string;
  svId: string;
  svHash: Hex;
  ownerToken: string;
  agentToken: string;
  targetId: string;
  mandateId: Hex;
  vault: Address;
  jobId: Hex;
  quoteId: string;
};

let providerV2: ReturnType<typeof createProvider>;
let providerV1: ReturnType<typeof createProvider>;

const manifest = (over: Partial<ServiceManifestV2> = {}): ServiceManifestV2 => ({
  type: "fedora.service-manifest",
  schemaVersion: "2.0",
  serviceId: st.serviceId,
  version: "1.0.0",
  providerId: st.providerId,
  categoryId: "software.api",
  capabilities: ["api.validate"],
  profiles: [PROFILE],
  inputSchemaRef: API_REPLAY_V1.schemas.input,
  outputSchemaRef: API_REPLAY_V1.schemas.output,
  runtime: { tier: "external", endpoint: `${P.origin}/jobs` },
  riskTier: "low",
  pricing: { mode: "fixed_job", token: s.token, baseUnits: PRICE },
  limits: { maxRuntimeSeconds: 120, maxConcurrency: 4 },
  dataPolicy: { maxClass: "public", retentionDays: 7, trainingAllowed: false },
  payoutAddress: s.accounts.providerP.address,
  modelConfigDeclared: null,
  ...over,
});

const intent = (over: Partial<Intent> = {}): Intent => ({
  type: "fedora.intent",
  schemaVersion: "2.0",
  categoryId: "software.api",
  requiredCapabilities: ["api.validate"],
  serviceVersionId: st.svId,
  input: {
    targetRef: st.targetId,
    suiteId: API_SUITE_V1.suiteId,
    suiteHash: suiteHash(API_SUITE_V1),
    revision: P.fixture.revision,
  },
  acceptance: {},
  dataClass: "public",
  maxTotalBaseUnits: "2000000",
  maxDurationSeconds: 900,
  mandateId: st.mandateId,
  ...over,
});

const balance = (who: Address) =>
  s.publicClient.readContract({
    address: s.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [who],
  });

async function publishVersion(m: ServiceManifestV2) {
  const r = await P.call("POST", `/v2/services/${st.serviceId}/versions`, {
    token: st.providerToken,
    body: {
      manifest: m,
      signature: await s.accounts.providerP.signMessage!({
        message: { raw: serviceVersionHash(m) },
      }),
    },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const id = r.body.id as string;
  const q = await P.call(
    "POST",
    `/v2/service-versions/${id}/qualifications?profileId=${PROFILE.id}`,
    {
      token: st.providerToken,
    },
  );
  expect(q.status, JSON.stringify(q.body)).toBe(202);
  const rec = await P.call("POST", `/v2/qualifications/${q.body.id}/result`, {
    token: P.platformToken,
    body: {
      status: "QUALIFIED",
      profile: PROFILE,
      goldSetHash: API_REPLAY_V1.qualification.goldSetHash,
      report: { cases: 12, repeats: 2, trials: 24, validDeliveries: 24 },
    },
  });
  expect(rec.status, JSON.stringify(rec.body)).toBe(200);
  const pub = await P.call("POST", `/v2/service-versions/${id}/publish`, {
    token: st.providerToken,
  });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
  expect(pub.body.hireable).toBe(true);
  return { id, hash: r.body.serviceVersionHash as Hex };
}

beforeAll(async () => {
  P = await startPlatform();
  s = P.s;
  // The provider is onboarded and verified through v1 (shared identity); its v1 service stays as a control.
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  const [p] = await s.sql<{ id: string }[]>`SELECT id FROM providers ORDER BY created_at LIMIT 1`;
  st.providerId = p!.id;
  const svc = await P.call("POST", "/v2/services", {
    token: st.providerToken,
    body: { slug: "ref-api-v2", categoryId: "software.api" },
  });
  expect(svc.status, JSON.stringify(svc.body)).toBe(201);
  st.serviceId = svc.body.id;
  const v = await publishVersion(manifest());
  st.svId = v.id;
  st.svHash = v.hash;

  const cust = await setupCustomer(P, st.svId);
  Object.assign(st, {
    ownerToken: cust.ownerToken,
    agentToken: cust.agent.token,
    targetId: cust.targetId,
    mandateId: cust.mandateId,
    vault: cust.vault,
  });
  const sp = await P.servicePrincipal(st.providerToken, [
    "provider:jobs",
    "provider:quotes:sign",
    "jobs:read",
  ]);
  const common = {
    apiUrl: P.baseUrl,
    principalId: sp.principalId,
    clientSecret: sp.clientSecret,
    privateKey: s.accounts.providerP.privateKey,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
  };
  providerV2 = createProvider({
    ...common,
    apiVersion: "2.0",
    handler: referenceHandlerV2({ allowPrivate: true }),
    quotes: { serviceVersions: { [st.svHash]: PRICE } },
  });
  providerV1 = createProvider({ ...common, handler: async () => ({ refuse: ["NOT_EXPECTED"] }) });
}, 180_000);

afterAll(async () => {
  await P?.stop();
});

describe("intent normalization (deterministic, no LLM)", () => {
  it("resolves the category and lists eligible and excluded services with reasons", async () => {
    const r = await P.call("POST", "/v2/intents/normalize", {
      token: st.agentToken,
      body: intent({ categoryId: undefined, serviceVersionId: undefined } as never),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.categoryId).toBe("software.api");
    expect(r.body.eligible.map((e: any) => e.serviceVersionId)).toEqual([st.svId]);
    expect(r.body.eligible[0]).toMatchObject({ profile: PROFILE, totalBaseUnits: "2000000" });
    // The v1 service of the same category is listed as excluded, pointing to /v1.
    expect(
      r.body.excluded.some((x: any) => x.reasons.some((m: string) => m.startsWith("V1_SERVICE"))),
    ).toBe(true);
  });

  it("asks for clarification instead of guessing, and refuses unknown categories", async () => {
    const unknown = await P.call("POST", "/v2/intents/normalize", {
      token: st.agentToken,
      body: intent({ categoryId: "unknown.thing" }),
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body.code).toBe("UNKNOWN_CATEGORY");
    const vague = await P.call("POST", "/v2/intents/normalize", {
      token: st.agentToken,
      body: intent({
        categoryId: undefined,
        requiredCapabilities: ["no.such.capability"],
      } as never),
    });
    expect(vague.status).toBe(422);
    expect(vague.body.code).toBe("CLARIFICATION_REQUIRED");
  });
});

describe("refusals happen before any quote or transmission", () => {
  const count = async () =>
    (await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!.n;

  it("G-06: internal data is never sent to an external runtime", async () => {
    const before = await count();
    const r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ dataClass: "internal" }),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(r.body.code).toBe("DATA_SCOPE_DENIED");
    expect(await count()).toBe(before);
    const [d] = await s.sql<{ reason: string }[]>`
      SELECT reason FROM audit_events WHERE action = 'quote.create' AND decision = 'DENY' ORDER BY occurred_at DESC, id DESC LIMIT 1`;
    expect(d!.reason).toBe("DATA_SCOPE_DENIED");
  });

  it("G-05: an assurance mode the profile does not provide excludes the service", async () => {
    const before = await count();
    const r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ requiredAssuranceModes: ["a4-human-review"] }),
    });
    expect(r.body.code).toBe("PROFILE_NOT_ENABLED");
    expect(JSON.stringify(r.body.details)).toMatch(/ASSURANCE_NOT_MET/);
    expect(await count()).toBe(before);
  });

  it("refuses input that fails the profile schema, an unapproved target, and an over-budget request", async () => {
    const before = await count();
    const badInput = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ input: { targetRef: st.targetId } }),
    });
    expect(badInput.body.code).toBe("VALIDATION_FAILED");
    const otherTarget = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ input: { ...(intent().input as object), targetRef: "tgt_notmine" } }),
    });
    expect(otherTarget.body.code).toBe("TARGET_NOT_APPROVED");
    const poor = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent({ maxTotalBaseUnits: "1999999" }),
    });
    expect(poor.body.code).toBe("BUDGET_EXCEEDED");
    expect(await count()).toBe(before);
  });
});

describe("Step 5 exit gate: a v2 job settles through the generic pipeline", () => {
  const before = {} as Record<"provider" | "evaluator" | "platform", bigint>;

  it("quotes an AgreementV2 pinned to the exact profile version; the SDK signs it", async () => {
    before.provider = await balance(s.accounts.providerP.address);
    before.evaluator = await balance(s.accounts.evaluator.address);
    before.platform = await balance(s.accounts.platform.address);
    const q = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: intent() });
    expect(q.status, JSON.stringify(q.body)).toBe(202);
    expect(q.body.agreement).toMatchObject({
      schemaVersion: "2.0",
      categoryId: "software.api",
      capability: "api.validate",
      profile: PROFILE,
      serviceVersionHash: st.svHash,
      dataPolicy: { class: "public" },
    });
    st.quoteId = q.body.quoteId;
    st.jobId = q.body.jobId;
    // v1 views never show v2 quotes.
    expect((await P.call("GET", `/v1/quotes/${st.quoteId}`, { token: st.agentToken })).status).toBe(
      404,
    );
    const signed = await providerV2.signPendingQuotes();
    expect(signed.signed).toEqual([st.quoteId]);
    const view = await P.call("GET", `/v2/quotes/${st.quoteId}`, { token: st.agentToken });
    expect(view.body.status).toBe("SIGNED");
  });

  it("funds, confirms from the chain and dispatches only to the v2 provider queue", async () => {
    const prep = await P.call("POST", "/v2/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: st.quoteId, mandateId: st.mandateId },
    });
    expect(prep.status, JSON.stringify(prep.body)).toBe(200);
    const txHash = await s.send("agentA", prep.body.transaction);
    const f = await P.call("POST", `/v2/jobs/${st.jobId}/fund`, {
      token: st.agentToken,
      body: { txHash },
    });
    expect(f.status, JSON.stringify(f.body)).toBe(202);
    await P.pumpUntil(
      async () =>
        (await P.call("GET", `/v2/jobs/${st.jobId}`, { token: st.agentToken })).body?.dispatch ===
        "DISPATCHED",
      "dispatch",
    );
    expect((await P.call("GET", `/v1/jobs/${st.jobId}`, { token: st.agentToken })).status).toBe(
      404,
    );
    // A v1 provider process never leases a v2 job.
    expect((await providerV1.pollOnce()).kind).toBe("idle");
  });

  it("G-04: a version registered after funding does not change the funded job", async () => {
    await publishVersion(
      manifest({
        version: "1.1.0",
        pricing: { mode: "fixed_job", token: s.token, baseUnits: "100" },
      }),
    );
    const [q] = await s.sql<
      { agreement: any }[]
    >`SELECT agreement FROM quotes WHERE id = ${st.quoteId}`;
    expect(q!.agreement.serviceVersionHash).toBe(st.svHash);
    expect(q!.agreement.price.worker).toBe(PRICE);
    expect(q!.agreement.profile).toEqual(PROFILE);
  });

  it("the v2 SDK verifies funding on chain, runs the worker and submits v2 evidence", async () => {
    const out = await providerV2.pollOnce();
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "submitted", jobId: st.jobId });
    const [e] = await s.sql<{ manifest: any }[]>`
      SELECT e.manifest FROM executions e JOIN jobs j ON j.id = e.job_row_id
       WHERE j.job_id = ${st.jobId} AND e.status = 'DELIVERED'`;
    expect(e!.manifest).toMatchObject({ schemaVersion: "2.0", profile: PROFILE });
  });

  it("the evaluator runs the exact plugin, signs a v2 verdict, and every claim is paid", async () => {
    await P.pumpUntil(async () => {
      const rows = await s.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
         WHERE j.job_id = ${st.jobId} AND c.paid = c.credited AND c.credited > 0`;
      return (rows[0]?.n ?? 0) === 3;
    }, "three paid claims");
    const [ev] = await s.sql<{ record: any; decision: string }[]>`
      SELECT e.record, e.decision FROM evaluations e JOIN jobs j ON j.id = e.job_row_id
       WHERE j.job_id = ${st.jobId} AND e.decision <> 'INCONCLUSIVE'`;
    expect(ev!.decision).toBe("ACCEPT");
    expect(ev!.record).toMatchObject({
      schemaVersion: "2.0",
      profile: PROFILE,
      deliveryDecision: "ACCEPT",
    });
    expect((await balance(s.accounts.providerP.address)) - before.provider).toBe(1_600_000n);
    expect((await balance(s.accounts.evaluator.address)) - before.evaluator).toBe(250_000n);
    expect((await balance(s.accounts.platform.address)) - before.platform).toBe(150_000n);
  });

  it("issues a v2 receipt naming the category, the profile version and the subject outcome", async () => {
    const r = await P.call("GET", `/v2/jobs/${st.jobId}/receipt`, { token: st.agentToken });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      schemaVersion: "2.0",
      status: "COMPLETED",
      commitments: { categoryId: "software.api", capability: "api.validate", profile: PROFILE },
      outcome: { settlementPath: "ACCEPTED", deliveryVerdict: "ACCEPT", profile: PROFILE },
    });
    expect(r.body.outcome.subjectOutcome).toEqual(expect.any(Object));
    for (const k of ["funding", "evidence", "settlement"])
      expect(r.body.transactions[k].txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(r.body.commitments.testSuiteHash).toBeUndefined();
  });
});

describe("Python provider SDK: a second v2 job, delivered by a Python process", () => {
  it("leases, checks funding on chain, uploads, signs and delivers; the evaluator accepts", async () => {
    // The worker the Python provider delegates to (the honest reference worker, over HTTP).
    const work = referenceHandlerV2({ allowPrivate: true });
    const worker = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const job = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const out = await work({ ...job, signal: new AbortController().signal });
      const body =
        "refuse" in out
          ? out
          : {
              ...out,
              files: Object.fromEntries(
                Object.entries(out.files).map(([n, f]) => [
                  n,
                  { b64: Buffer.from(f.bytes).toString("base64"), mediaType: f.mediaType },
                ]),
              ),
            };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((r) => worker.listen(0, "127.0.0.1", r));
    const workerUrl = `http://127.0.0.1:${(worker.address() as { port: number }).port}/`;
    try {
      const q = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: intent() });
      expect(q.status, JSON.stringify(q.body)).toBe(202);
      expect((await providerV2.signPendingQuotes()).signed).toEqual([q.body.quoteId]);
      const prep = await P.call("POST", "/v2/jobs/prepare", {
        token: st.agentToken,
        body: { quoteId: q.body.quoteId, mandateId: st.mandateId },
      });
      const fundTx = await s.send("agentA", prep.body.transaction);
      await P.call("POST", `/v2/jobs/${q.body.jobId}/fund`, {
        token: st.agentToken,
        body: { txHash: fundTx },
      });
      const jobId = q.body.jobId as Hex;
      await P.pumpUntil(
        async () =>
          (await P.call("GET", `/v2/jobs/${jobId}`, { token: st.agentToken })).body?.dispatch ===
          "DISPATCHED",
        "dispatch",
      );
      const sp = await P.servicePrincipal(st.providerToken, ["provider:jobs"]);
      // Asynchronous: the API under test runs in this process and must keep answering.
      const run = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        execFile(
          "python3",
          ["-I", path.join(import.meta.dirname, "python-provider.py")],
          {
            encoding: "utf8",
            timeout: 120_000,
            env: {
              PATH: process.env.PATH ?? "",
              FEDORA_API: P.baseUrl,
              PRINCIPAL_ID: sp.principalId,
              CLIENT_SECRET: sp.clientSecret,
              PROVIDER_KEY: s.accounts.providerP.privateKey,
              RPC_URL: s.rpcUrl,
              CHAIN_ID: "31337",
              ESCROW: s.escrow,
              WORKER_URL: workerUrl,
            },
          },
          (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout, stderr }),
        );
      });
      expect(run.code, run.stderr).toBe(0);
      const out = JSON.parse(run.stdout.trim().split("\n").pop()!);
      expect(out, run.stdout).toMatchObject({ kind: "delivered", jobId });
      // The Python SDK does not sign Ethereum transactions: the provider's own wallet sends submit.
      await s.send("providerP", out.submit);
      await P.pumpUntil(async () => {
        const rows = await s.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
           WHERE j.job_id = ${jobId} AND c.paid = c.credited AND c.credited > 0`;
        return (rows[0]?.n ?? 0) === 3;
      }, "python job paid");
      const r = await P.call("GET", `/v2/jobs/${jobId}/receipt`, { token: st.agentToken });
      expect(r.body.outcome).toMatchObject({
        settlementPath: "ACCEPTED",
        deliveryVerdict: "ACCEPT",
      });
      const [e] = await s.sql<{ delivery_signature: string | null }[]>`
        SELECT e.delivery_signature FROM executions e JOIN jobs j ON j.id = e.job_row_id
         WHERE j.job_id = ${jobId} AND e.status = 'DELIVERED'`;
      expect(e!.delivery_signature).toMatch(/^0x[0-9a-f]{130}$/);
    } finally {
      await new Promise((r) => worker.close(r));
    }
  }, 180_000);
});

describe("CLI v2", () => {
  const cli = async (args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      args,
      { FEDORA_API_URL: P.baseUrl, FEDORA_TOKEN: st.agentToken, FEDORA_MANDATE_ID: st.mandateId },
      { out: (l) => void out.push(l), err: (l) => void err.push(l) },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  it("lists categories, dry-runs an intent, and reads a v2 receipt", async () => {
    const cats = await cli(["categories", "--hireable", "--json"]);
    expect(cats.code, cats.err).toBe(0);
    expect(JSON.parse(cats.out).map((c: any) => c.categoryId)).toEqual(SEEDED_HIREABLE);

    const dir = await mkdtemp(path.join(tmpdir(), "fedora-cli-"));
    const input = path.join(dir, "input.json");
    await writeFile(input, JSON.stringify(intent().input));
    const dry = await cli([
      "hire",
      "--category",
      "software.api",
      "--capability",
      "api.validate",
      "--input",
      input,
      "--max",
      "2",
      "--dry-run",
    ]);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toContain(`eligible  ${st.svId}`);
    const denied = await cli([
      "hire",
      "--capability",
      "api.validate",
      "--category",
      "software.api",
      "--service",
      st.svId,
      "--input",
      input,
      "--max",
      "2",
      "--data-class",
      "internal",
    ]);
    expect(denied.code).toBe(3);
    expect(denied.err).toMatch(/DATA_SCOPE_DENIED/);

    const rc = await cli(["receipt", "--job", st.jobId]);
    expect(rc.code, rc.err).toBe(0);
    expect(rc.out).toContain("api-replay-v1@1.0.0");
  });
});
