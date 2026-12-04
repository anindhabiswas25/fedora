import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { ArtifactVault, fsBlobStore } from "@fedora/api/artifacts";
import { sha256Label } from "@fedora/domain";
import { jobEscrowAbi, quoteFromAgreement, serviceVersionHash } from "@fedora/qday";
import type { ServiceManifest } from "@fedora/schemas";
import { Queue } from "bullmq";
import { type Account, type Address, erc20Abi, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningFixture, startFixture } from "../../../fixtures/staging-app/src/index.ts";
import { API_SUITE_V1, suiteHash } from "../../../packages/profiles/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import { referenceHandler } from "../../../providers/reference-api/src/index.ts";
import { createChain } from "../../api/src/chain.ts";
import {
  providerEndpoint,
  type Role,
  type Stack,
  startStack,
} from "../../api/test-integration/harness.ts";
import { createEvaluatorWorker } from "../../evaluator/src/index.ts";
import { createIndexer } from "../../indexer/src/index.ts";
import {
  consumeOnce,
  createDispatcher,
  createEventConsumer,
  createHandlers,
  createKeeper,
  EVALUATIONS_QUEUE,
  EVENTS_QUEUE,
  type EventEnvelope,
  type QueueConfig,
  redisConnection,
} from "../src/index.ts";

/**
 * Step 5 exit gate on a private Anvil chain (live Aevum waits on faucet funding):
 *   (a) accepted job: fund → confirmed index → dispatch → SDK provider runs the reference worker →
 *       presigned upload → delivery → submit → evaluator replays and signs → keeper relays settle →
 *       keeper pays provider, evaluator and platform → receipt with every tx hash
 *   (b) timeout refund: nobody delivers → keeper expires after the deadline → refund paid to the vault
 *   API-T02 duplicates and replays, API-T05 202 + status recovery, API-T06 fake tx hash never funds,
 *   and the reorg rule: dispatch stops when canonical funding disappears.
 */
const ORIGIN = "https://provider-e2e.test";
const CONFIRMATIONS = 1;

let s: Stack;
let fixture: RunningFixture;
let endpoint: Awaited<ReturnType<typeof providerEndpoint>>;
let artifactDir: string;
let baseUrl: string;
let queueCfg: QueueConfig;
let indexer: ReturnType<typeof createIndexer>;
let dispatcher: ReturnType<typeof createDispatcher>;
let handlers: ReturnType<typeof createHandlers>;
let consumer: ReturnType<typeof createEventConsumer>;
let evaluator: ReturnType<typeof createEvaluatorWorker>;
let evaluatorRun: ReturnType<ReturnType<typeof createEvaluatorWorker>["start"]>;
let keeper: ReturnType<typeof createKeeper>;
let provider: ReturnType<typeof createProvider>;
let providerCreds: { principalId: string; clientSecret: string };
let queues: Queue[];
let startBlock: bigint;

const st = {} as {
  providerToken: string;
  svId: string;
  ownerToken: string;
  agentToken: string;
  targetId: string;
  mandateId: Hex;
  vault: Address;
};

const MASTER_KEY = randomBytes(32).toString("hex");

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  await new Promise((r) => srv.close(r));
  return port;
}

async function call(
  method: "GET" | "POST",
  url: string,
  opts: { token?: string; body?: unknown; key?: string; headers?: Record<string, string> } = {},
) {
  const r = await s.app.inject({
    method,
    url,
    headers: {
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(method === "POST" ? { "idempotency-key": opts.key ?? randomUUID() } : {}),
      ...(opts.headers ?? {}),
    },
    ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
  });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, headers: r.headers };
}

async function signIn(account: Account): Promise<string> {
  const ch = await call("POST", "/v1/auth/wallet/challenge", {
    body: { address: account.address },
  });
  const signature = await account.signMessage!({ message: ch.body.message });
  const v = await call("POST", "/v1/auth/wallet/verify", {
    body: { challengeId: ch.body.challengeId, signature },
  });
  return v.body.token;
}

async function servicePrincipal(token: string, scopes: string[]) {
  const p = await call("POST", "/v1/principals", {
    token,
    body: { name: `sp-${randomUUID().slice(0, 8)}`, scopes },
  });
  expect(p.status).toBe(201);
  const t = await call("POST", "/v1/auth/token", {
    body: { principalId: p.body.principalId, clientSecret: p.body.clientSecret },
  });
  return {
    principalId: p.body.principalId as string,
    clientSecret: p.body.clientSecret as string,
    token: t.body.token as string,
  };
}

const rpc = (method: string, params: unknown[] = []) =>
  s.publicClient.request({ method: method as never, params: params as never });
const mine = () => rpc("evm_mine");

async function until(cond: () => Promise<boolean>, what: string, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function drained() {
  await until(async () => {
    for (const q of queues) {
      const c = await q.getJobCounts("waiting", "active", "prioritized");
      if (Object.values(c).some((n) => n > 0)) return false;
    }
    return true;
  }, "queues to drain");
}

/** One turn of the platform: confirm blocks, index, publish the outbox, let consumers run, keep deadlines. */
async function turn() {
  await mine();
  await indexer.catchUp();
  while ((await dispatcher.publishOnce()) > 0) {}
  await drained();
  await keeper.tick();
}

async function pumpUntil(cond: () => Promise<boolean>, what: string, maxTurns = 40) {
  for (let i = 0; i < maxTurns; i++) {
    if (await cond()) return;
    await turn();
  }
  throw new Error(`not reached after ${maxTurns} turns: ${what}`);
}

const jobStatus = async (jobId: Hex) =>
  (await call("GET", `/v1/jobs/${jobId}`, { token: st.agentToken })).body;

async function signQuote(quote: any, signer: Role = "providerP"): Promise<Hex> {
  const td = quote.typedData;
  const big = [
    "workerFee",
    "evaluatorFee",
    "platformFee",
    "quoteExpiry",
    "deliveryDeadline",
    "reviewDeadline",
  ];
  const message = Object.fromEntries(
    Object.entries(td.message as Record<string, string>).map(([k, v]) => [
      k,
      big.includes(k) ? BigInt(v) : v,
    ]),
  );
  return s.accounts[signer].signTypedData!({ ...td, message } as never);
}

/** Quote → provider signature → prepared fundJob. */
async function signedQuote() {
  const q = await call("POST", "/v1/quotes", {
    token: st.agentToken,
    body: {
      serviceVersionId: st.svId,
      targetRef: st.targetId,
      suiteId: API_SUITE_V1.suiteId,
      mandateId: st.mandateId,
      maxTotalBaseUnits: "2000000",
      requiredEvaluation: "api-replay-v1",
    },
  });
  expect(q.status, JSON.stringify(q.body)).toBe(202);
  const signed = await call("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
    token: st.providerToken,
    body: { signature: await signQuote(q.body) },
  });
  expect(signed.status).toBe(200);
  const prep = await call("POST", "/v1/jobs/prepare", {
    token: st.agentToken,
    body: { quoteId: q.body.quoteId, mandateId: st.mandateId },
  });
  expect(prep.status).toBe(200);
  return { quote: q.body, jobId: q.body.jobId as Hex, tx: prep.body.transaction };
}

async function fundedJob() {
  const q = await signedQuote();
  const txHash = await s.send("agentA", q.tx);
  return { ...q, txHash };
}

const balance = (who: Address) =>
  s.publicClient.readContract({
    address: s.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [who],
  });

beforeAll(async () => {
  fixture = await startFixture();
  endpoint = await providerEndpoint();
  artifactDir = await mkdtemp(path.join(tmpdir(), "fedora-artifacts-"));
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  s = await startStack({
    DEV_PROVIDER_ROUTES: JSON.stringify({ [ORIGIN]: endpoint.url }),
    PORT: String(port),
    PUBLIC_BASE_URL: baseUrl,
    ARTIFACT_DIR: artifactDir,
    ARTIFACT_MASTER_KEY: MASTER_KEY,
  });
  await s.app.listen({ port, host: "127.0.0.1" });
  startBlock = await s.publicClient.getBlockNumber();

  // Platform runner (records qualification results).
  const { bootstrapPlatform } = await import("../../api/src/cli/bootstrap.ts");
  const runner = await bootstrapPlatform(s.sql);
  const platformToken = (
    await call("POST", "/v1/auth/token", {
      body: { principalId: runner.principalId, clientSecret: runner.clientSecret },
    })
  ).body.token;

  // Provider P: onboard, publish, qualify (recorded directly: this test is about the job loop).
  const pAcct = s.accounts.providerP;
  st.providerToken = await signIn(pAcct);
  expect(
    (
      await call("POST", "/v1/organizations", {
        token: st.providerToken,
        body: { name: "Ref", kind: "provider" },
      })
    ).status,
  ).toBe(201);
  const prov = await call("POST", "/v1/providers", {
    token: st.providerToken,
    body: { displayName: "Reference" },
  });
  const ch = await call("POST", `/v1/providers/${prov.body.id}/challenge`, {
    token: st.providerToken,
    body: { endpoint: `${ORIGIN}/jobs` },
  });
  endpoint.serve(ch.body.challengeId, ch.body.token);
  await call("POST", `/v1/providers/${prov.body.id}/challenge/${ch.body.challengeId}/verify`, {
    token: st.providerToken,
    body: {},
  });
  const svc = await call("POST", "/v1/services", {
    token: st.providerToken,
    body: { slug: "ref-api", capability: "api_validation" },
  });
  const m: ServiceManifest = {
    type: "fedora.service-manifest",
    schemaVersion: "1.0",
    serviceId: svc.body.id,
    version: "1.0.0",
    providerId: prov.body.id,
    capability: "api_validation",
    endpoint: `${ORIGIN}/jobs`,
    inputSchemaRef: sha256Label("api-replay-v1-input"),
    outputSchemaRef: sha256Label("api-replay-v1-output"),
    evaluationProfile: "api-replay-v1",
    runtimeTier: "managed",
    payoutAddress: pAcct.address,
    priceBaseUnits: "1600000",
    maxRuntimeSeconds: 120,
    maxConcurrency: 10,
    dataClassMax: "public",
    retentionDays: 7,
    trainingOnCustomerData: false,
    modelConfigDeclared: null,
  };
  const v = await call("POST", `/v1/services/${svc.body.id}/versions`, {
    token: st.providerToken,
    body: {
      manifest: m,
      signature: await pAcct.signMessage!({ message: { raw: serviceVersionHash(m) } }),
    },
  });
  expect(v.status).toBe(201);
  st.svId = v.body.id;
  const ql = await call("POST", `/v1/service-versions/${st.svId}/qualifications`, {
    token: st.providerToken,
  });
  await call("POST", `/v1/qualifications/${ql.body.id}/result`, {
    token: platformToken,
    body: {
      status: "QUALIFIED",
      suiteHash: suiteHash(API_SUITE_V1),
      report: { trials: 1, validDeliveries: 1 },
    },
  });
  expect(
    (await call("POST", `/v1/service-versions/${st.svId}/publish`, { token: st.providerToken }))
      .status,
  ).toBe(200);
  const providerSp = await servicePrincipal(st.providerToken, ["provider:jobs", "jobs:read"]);
  providerCreds = providerSp;

  // Customer A: org, the fixture as approved target, mandate on chain, a scoped agent.
  st.ownerToken = await signIn(s.accounts.ownerA);
  await call("POST", "/v1/organizations", {
    token: st.ownerToken,
    body: { name: "Customer", kind: "customer" },
  });
  const tgt = await call("POST", "/v1/targets", {
    token: st.ownerToken,
    body: {
      name: "staging fixture",
      baseUrl: fixture.baseUrl,
      revision: fixture.revision,
      dataClass: "public",
      suites: [
        {
          suiteId: API_SUITE_V1.suiteId,
          suiteHash: suiteHash(API_SUITE_V1),
          profile: "api-replay-v1",
        },
      ],
    },
  });
  expect(tgt.status).toBe(201);
  st.targetId = tgt.body.id;
  const now = Math.floor(Date.now() / 1000);
  const prep = await call("POST", "/v1/mandates/prepare", {
    token: st.ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: now + 7 * 86_400,
      maxJobDuration: 900,
      totalCap: "20000000",
      dailyCap: "20000000",
      perJobCap: "2000000",
      depositBaseUnits: "20000000",
      allowedServiceVersionIds: [st.svId],
    },
  });
  expect(prep.status).toBe(201);
  st.mandateId = prep.body.mandateId;
  for (const tx of prep.body.transactions) await s.send("ownerA", tx);
  expect(
    (await call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: st.ownerToken })).body.status,
  ).toBe("ACTIVE");
  st.vault = (
    await createChain(s.config, s.publicClient).predictVault(s.accounts.ownerA.address)
  ).toLowerCase() as Address;
  st.agentToken = (
    await servicePrincipal(st.ownerToken, [
      "quotes:create",
      "quotes:read",
      "jobs:prepare",
      "jobs:fund",
      "jobs:read",
    ])
  ).token;

  // The platform processes.
  queueCfg = {
    connection: redisConnection(),
    prefix: `fedora-it-${randomBytes(4).toString("hex")}`,
  };
  queues = [EVENTS_QUEUE, EVALUATIONS_QUEUE].map((n) => new Queue(n, { ...queueCfg }));
  indexer = createIndexer({
    sql: s.sql,
    client: s.publicClient,
    chainId: 31337,
    escrow: s.escrow,
    confirmations: CONFIRMATIONS,
    startBlock,
  });
  dispatcher = createDispatcher({ sql: s.sql, queue: queueCfg });
  handlers = createHandlers({ queue: queueCfg });
  consumer = createEventConsumer({ sql: s.sql, queue: queueCfg, handlers: handlers.handlers });
  evaluator = createEvaluatorWorker({
    sql: s.sql,
    client: s.publicClient,
    artifacts: new ArtifactVault(Buffer.from(MASTER_KEY, "hex"), fsBlobStore(artifactDir)),
    escrow: s.escrow,
    chainId: 31337,
    privateKey: s.accounts.evaluator.privateKey,
    allowPrivateTargets: true,
  });
  evaluatorRun = evaluator.start(queueCfg);
  keeper = createKeeper({
    sql: s.sql,
    client: s.publicClient,
    account: s.accounts.deployer,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
  });
  provider = createProvider({
    apiUrl: baseUrl,
    principalId: providerSp.principalId,
    clientSecret: providerSp.clientSecret,
    privateKey: s.accounts.providerP.privateKey,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
    handler: referenceHandler({ allowPrivate: true }),
  });
}, 180_000);

afterAll(async () => {
  await evaluatorRun?.close();
  await consumer?.close();
  await handlers?.close();
  await dispatcher?.close();
  for (const q of queues ?? []) {
    await q.obliterate({ force: true }).catch(() => {});
    await q.close();
  }
  await fixture?.close();
  await endpoint?.close();
  await s?.stop();
  if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
});

describe("Step 5 exit gate (a): accepted job pays provider, evaluator and platform", () => {
  let jobId: Hex;
  const before = {} as Record<"provider" | "evaluator" | "platform", bigint>;

  it("reports funding with 202 and confirms it only from the chain (API-T05)", async () => {
    before.provider = await balance(s.accounts.providerP.address);
    before.evaluator = await balance(s.accounts.evaluator.address);
    before.platform = await balance(s.accounts.platform.address);
    const j = await fundedJob();
    jobId = j.jobId;
    const r = await call("POST", `/v1/jobs/${jobId}/fund`, {
      token: st.agentToken,
      body: { txHash: j.txHash },
    });
    expect(r.status).toBe(202);
    expect(r.body.status).toBe("FUNDING_PENDING");

    // Not yet at the confirmation depth: still pending, and nothing to lease.
    await indexer.catchUp();
    expect((await jobStatus(jobId)).status).toBe("FUNDING_PENDING");
    expect((await provider.pollOnce()).kind).toBe("idle");

    await pumpUntil(async () => (await jobStatus(jobId)).dispatch === "DISPATCHED", "dispatch");
    const v = await jobStatus(jobId);
    expect(v.status).toBe("FUNDED");
    expect(v.chain.fundedTx).toBe(j.txHash.toLowerCase());
  });

  it("the SDK provider verifies funding itself, runs the suite, uploads and submits", async () => {
    const out = await provider.pollOnce();
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "submitted" });
    if (out.kind !== "submitted") return;
    expect(out.jobId).toBe(jobId);
    // The fixture saw only in-scope GETs from the worker.
    expect(
      fixture.requests.every(
        (r) =>
          r.method === "GET" && (r.path.startsWith("/api/") || r.path === "/__fixture/revision"),
      ),
    ).toBe(true);
    // Evidence is stored encrypted: the raw blob is not the plaintext.
    const [a] = await s.sql<
      { storage_key: string }[]
    >`SELECT storage_key FROM artifacts WHERE name = 'results.json' LIMIT 1`;
    const raw = await fsBlobStore(artifactDir).get(a!.storage_key);
    expect(Buffer.from(raw!).toString("utf8")).not.toContain("fedora.api-replay-results");
  });

  it("evaluates, relays the signed verdict, and pays every claim", async () => {
    await pumpUntil(async () => {
      const rows = await s.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
         WHERE j.job_id = ${jobId} AND c.paid = c.credited AND c.credited > 0`;
      return (rows[0]?.n ?? 0) === 3;
    }, "three paid claims");
    expect((await jobStatus(jobId)).status).toBe("COMPLETED");
    expect((await balance(s.accounts.providerP.address)) - before.provider).toBe(1_600_000n);
    expect((await balance(s.accounts.evaluator.address)) - before.evaluator).toBe(250_000n);
    expect((await balance(s.accounts.platform.address)) - before.platform).toBe(150_000n);
  });

  it("issues a receipt with verdict, subject outcome, every claim and tx hash", async () => {
    const r = await call("GET", `/v1/jobs/${jobId}/receipt`, { token: st.agentToken });
    expect(r.status).toBe(200);
    const rc = r.body;
    expect(rc.status).toBe("COMPLETED");
    expect(rc.outcome.deliveryVerdict).toBe("ACCEPT");
    expect(rc.outcome.subjectOutcome).toBe("DEFECT_FOUND"); // api-suite-v1 finds the fixture's defects
    expect(rc.outcome.settlementPath).toBe("ACCEPTED");
    expect(rc.fees.total.baseUnits).toBe("2000000");
    expect(rc.chain).toMatchObject({ chainId: 31337, decimals: 6, vault: st.vault });
    expect(rc.commitments.evidenceHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(rc.commitments.verdictReasonHash).toMatch(/^0x[0-9a-f]{64}$/);
    for (const k of ["funding", "evidence", "settlement"])
      expect(rc.transactions[k].txHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(rc.claims.map((c: any) => [c.role, c.allocated.baseUnits, c.paid]).sort()).toEqual(
      [
        ["evaluator", "250000", true],
        ["platform", "150000", true],
        ["provider", "1600000", true],
      ].sort(),
    );
    for (const c of rc.claims) expect(c.claimTx).toMatch(/^0x[0-9a-f]{64}$/);
    expect(rc.evidence.availability).toBe("AVAILABLE");
    expect(rc.evidence.files.map((f: any) => f.name).sort()).toEqual([
      "manifest.json",
      "results.json",
    ]);
    expect(rc.limitations.join(" ")).toMatch(/not a security certification/);
    // The provider sees the same receipt; an unrelated org does not.
    expect(
      (await call("GET", `/v1/jobs/${jobId}/receipt`, { token: st.providerToken })).status,
    ).toBe(200);
    const stranger = await signIn(s.accounts.ownerB);
    await call("POST", "/v1/organizations", {
      token: stranger,
      body: { name: "B", kind: "customer" },
    });
    expect((await call("GET", `/v1/jobs/${jobId}/receipt`, { token: stranger })).status).toBe(404);
  });

  it("evidence downloads through a short-lived audited link, never anonymously", async () => {
    const u = await call("GET", `/v1/jobs/${jobId}/artifacts/results.json/url`, {
      token: st.agentToken,
    });
    expect(u.status).toBe(200);
    const res = await fetch(u.body.url);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const doc = (await res.json()) as { jobId: string };
    expect(doc.jobId).toBe(jobId);
    const forged = u.body.url.replace(/.$/, (c: string) => (c === "A" ? "B" : "A"));
    expect((await fetch(forged)).status).toBe(403);
    const [audited] = await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_events WHERE action = 'artifact.downloaded' AND subject = ${`${jobId}/results.json`}`;
    expect(audited?.n).toBe(1);
  });
});

describe("API-T02: duplicates and replays never double-dispatch or double-pay", () => {
  it("re-scanning old blocks adds no events, outbox rows or claims", async () => {
    const count = async () =>
      (
        await s.sql<{ e: number; o: number; c: string }[]>`
          SELECT (SELECT count(*)::int FROM chain_events) AS e, (SELECT count(*)::int FROM outbox) AS o,
                 (SELECT coalesce(sum(paid), 0)::text FROM claims) AS c`
      )[0];
    const a = await count();
    await s.sql`UPDATE chain_cursors SET last_block = ${(startBlock - 1n).toString()}`;
    await indexer.catchUp();
    const fresh = createIndexer({
      sql: s.sql,
      client: s.publicClient,
      chainId: 31337,
      escrow: s.escrow,
      confirmations: CONFIRMATIONS,
      startBlock,
    });
    await fresh.catchUp(); // a restarted indexer resumes from the stored cursor (API-T05 recovery)
    expect(await count()).toEqual(a);
  });

  it("a redelivered event is consumed once (inbox dedupe)", async () => {
    const [row] = await s.sql<
      {
        event_id: string;
        payload: any;
        correlation_id: string;
        sequence: string;
        occurred_at: Date;
      }[]
    >`
      SELECT event_id, payload, correlation_id, sequence::text, occurred_at FROM outbox
       WHERE type = 'job.funding_confirmed' ORDER BY sequence LIMIT 1`;
    const e: EventEnvelope = {
      eventId: row!.event_id,
      type: "job.funding_confirmed",
      schemaVersion: "1.0",
      jobId: row!.payload.jobId,
      sequence: Number(row!.sequence),
      occurredAt: row!.occurred_at.toISOString(),
      correlationId: row!.correlation_id,
      payload: row!.payload,
    };
    let ran = 0;
    const again = await consumeOnce(s.sql, "orchestrator.dispatch", e, async () => {
      ran++;
    });
    expect(again).toBe(false);
    expect(ran).toBe(0);
    // Re-publishing the same outbox row is deduplicated by BullMQ job id as well.
    await s.sql`UPDATE outbox SET published_at = NULL WHERE event_id = ${e.eventId}`;
    await dispatcher.publishOnce();
    await drained();
    const [d] = await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM outbox WHERE type = 'job.dispatched' AND payload->>'jobId' = ${e.jobId!}`;
    expect(d?.n).toBe(1);
  });

  it("duplicate fund reports and a replayed delivery change nothing", async () => {
    const j = await fundedJob();
    const key = randomUUID();
    const first = await call("POST", `/v1/jobs/${j.jobId}/fund`, {
      token: st.agentToken,
      key,
      body: { txHash: j.txHash },
    });
    const replay = await call("POST", `/v1/jobs/${j.jobId}/fund`, {
      token: st.agentToken,
      key,
      body: { txHash: j.txHash },
    });
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    await call("POST", `/v1/jobs/${j.jobId}/fund`, {
      token: st.agentToken,
      body: { txHash: j.txHash },
    });
    const [{ n }] = (await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM funding_submissions f JOIN jobs x ON x.id = f.job_row_id WHERE x.job_id = ${j.jobId}`) as unknown as [
      { n: number },
    ];
    expect(n).toBe(1);

    await pumpUntil(async () => (await jobStatus(j.jobId)).dispatch === "DISPATCHED", "dispatch");
    const out = await provider.pollOnce();
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "submitted" });
    // A second lease finds nothing: the delivered job is never offered again.
    expect((await provider.pollOnce()).kind).toBe("idle");
    // Settle and pay as usual; the claim keeper never pays twice.
    await pumpUntil(async () => (await jobStatus(j.jobId)).status === "COMPLETED", "settle");
    await pumpUntil(async () => {
      const paid = await s.sql<{ paid: string; credited: string }[]>`
        SELECT c.paid::text, c.credited::text FROM claims c JOIN jobs x ON x.id = c.job_row_id WHERE x.job_id = ${j.jobId}`;
      return paid.length === 3 && paid.every((p) => p.paid === p.credited);
    }, "three paid claims");
    // Extra turns after everything is paid: the keeper must find nothing left to pay.
    await turn();
    await turn();
    const [{ claims }] = (await s.sql<{ claims: number }[]>`
      SELECT count(*)::int AS claims FROM chain_events WHERE job_id = ${j.jobId} AND name = 'ClaimPaid' AND canonical`) as unknown as [
      { claims: number },
    ];
    expect(claims).toBe(3);
  });
});

describe("API-T06: a transaction hash never makes a job funded", () => {
  it("random, unrelated and reverted hashes all stay FUNDING_PENDING", async () => {
    const q = await signedQuote();
    const random = `0x${randomBytes(32).toString("hex")}` as Hex;
    // An unrelated successful tx: a plain token approval.
    const unrelated = await s.send("ownerA", {
      chainId: 31337,
      to: s.token,
      data: "0x095ea7b3000000000000000000000000000000000000000000000000000000000000dead0000000000000000000000000000000000000000000000000000000000000001",
      value: "0",
      description: "unrelated approve",
    });
    // A fundJob for this very quote with a forged provider signature: mined, but reverted.
    const forged = createChain(s.config, s.publicClient).fundJobTx(
      quoteFromAgreement(q.quote.agreement),
      await signQuote(q.quote, "providerQ"),
    );
    const { createWalletClient, http } = await import("viem");
    const { foundry } = await import("viem/chains");
    const w = createWalletClient({
      account: s.accounts.agentA,
      chain: foundry,
      transport: http(s.rpcUrl),
    });
    const reverted = await w.sendTransaction({ to: forged.to, data: forged.data, gas: 600_000n });
    expect((await s.publicClient.waitForTransactionReceipt({ hash: reverted })).status).toBe(
      "reverted",
    );

    for (const h of [random, unrelated, reverted]) {
      expect(
        (
          await call("POST", `/v1/jobs/${q.jobId}/fund`, {
            token: st.agentToken,
            body: { txHash: h },
          })
        ).status,
      ).toBe(202);
    }
    await turn();
    await turn();
    await indexer.reconcileFundingSubmissions();
    const v = await jobStatus(q.jobId);
    expect(v.status).toBe("FUNDING_PENDING");
    expect(v.dispatch).toBe("NOT_DISPATCHED");
    const obs = Object.fromEntries(v.reportedFundingTxs.map((t: any) => [t.txHash, t.observation]));
    expect(obs[random]).toBe("NOT_FOUND");
    expect(obs[unrelated.toLowerCase()]).toBe("NO_FUNDING_EVENT");
    expect(obs[reverted.toLowerCase()]).toBe("REVERTED");
    expect((await provider.pollOnce()).kind).toBe("idle");
  });
});

describe("reorg: dispatch stops when canonical funding disappears", () => {
  it("orphans the funding event, stops dispatch and revokes the lease", async () => {
    const q = await signedQuote();
    const snapshot = await rpc("evm_snapshot");
    await s.send("agentA", q.tx);
    await pumpUntil(async () => (await jobStatus(q.jobId)).dispatch === "DISPATCHED", "dispatch");
    // Lease it (raw API) but do not run it yet.
    const providerSp = await servicePrincipal(st.providerToken, ["provider:jobs"]);
    const lease = await call("POST", "/v1/provider/jobs/lease", { token: providerSp.token });
    expect(lease.status).toBe(200);
    expect(lease.body.jobId).toBe(q.jobId);

    // The funding block is replaced by a longer chain without it. (While the replacement is still
    // shorter than the blocks the indexer stored, the indexer waits rather than guessing.)
    const oldHeight = await s.publicClient.getBlockNumber();
    await rpc("evm_revert", [snapshot]);
    while ((await s.publicClient.getBlockNumber()) <= oldHeight + 1n) await mine();
    await indexer.catchUp();

    const v = await jobStatus(q.jobId);
    expect(v.status).toBe("FUNDING_PENDING");
    expect(v.dispatch).toBe("STOPPED");
    const ack = await call("POST", `/v1/provider/jobs/${q.jobId}/ack`, {
      token: providerSp.token,
      headers: { "fedora-lease": lease.body.leaseToken },
    });
    expect(ack.status).toBe(409);
    expect(
      (await call("POST", "/v1/provider/jobs/lease", { token: providerSp.token })).status,
    ).toBe(204);
    const [{ n }] = (await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM chain_events WHERE job_id = ${q.jobId} AND NOT canonical`) as unknown as [
      { n: number },
    ];
    expect(n).toBeGreaterThan(0);
    const [{ reverted }] = (await s.sql<{ reverted: number }[]>`
      SELECT count(*)::int AS reverted FROM outbox WHERE type = 'job.funding_reverted' AND payload->>'jobId' = ${q.jobId}`) as unknown as [
      { reverted: number },
    ];
    expect(reverted).toBe(1);
  });
});

describe("Step 5 exit gate (b): no delivery → keeper expires → refund to the vault", () => {
  it("refunds the full amount after the delivery deadline", async () => {
    const j = await fundedJob();
    await pumpUntil(async () => (await jobStatus(j.jobId)).status === "FUNDED", "funding");
    const vaultBefore = await balance(st.vault);
    // Nobody delivers. Move chain time past the delivery deadline.
    const job = await jobStatus(j.jobId);
    const now = Number((await s.publicClient.getBlock()).timestamp);
    await rpc("evm_increaseTime", [job.deliveryDeadline - now + 1]);
    await pumpUntil(async () => {
      const r = await s.sql<{ paid: string }[]>`
        SELECT c.paid::text FROM claims c JOIN jobs x ON x.id = c.job_row_id WHERE x.job_id = ${j.jobId}`;
      return r.length === 1 && r[0]!.paid === "2000000";
    }, "refund paid");
    expect((await balance(st.vault)) - vaultBefore).toBe(2_000_000n);
    const rc = (await call("GET", `/v1/jobs/${j.jobId}/receipt`, { token: st.agentToken })).body;
    expect(rc.status).toBe("EXPIRED");
    expect(rc.outcome.settlementPath).toBe("EXPIRED");
    expect(rc.outcome.deliveryVerdict).toBeNull();
    expect(rc.claims).toEqual([
      expect.objectContaining({
        role: "refund",
        beneficiary: st.vault,
        paid: true,
        claimTx: expect.stringMatching(/^0x/),
      }),
    ]);
    expect(rc.transactions.settlement.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    // The escrow holds nothing for this job any more.
    const onchain = await s.publicClient.readContract({
      address: s.escrow,
      abi: jobEscrowAbi,
      functionName: "getJob",
      args: [j.jobId],
    });
    expect(onchain.status).toBe(5);
  });
});

describe("indexer fails closed on RPC errors", () => {
  it("an RPC error during the reorg check orphans nothing and aborts the scan", async () => {
    const orphaned = async () =>
      (
        await s.sql<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM chain_events WHERE NOT canonical`
      )[0]?.n;
    const before = await orphaned();
    const flaky = new Proxy(s.publicClient, {
      get(target, prop, recv) {
        if (prop === "getBlock") return async () => Promise.reject(new Error("RPC unavailable"));
        return Reflect.get(target, prop, recv);
      },
    });
    const broken = createIndexer({
      sql: s.sql,
      client: flaky,
      chainId: 31337,
      escrow: s.escrow,
      confirmations: CONFIRMATIONS,
      startBlock,
    });
    await expect(broken.catchUp()).rejects.toThrow("RPC unavailable");
    expect(await orphaned()).toBe(before);
  });

  it("a log orphaned earlier and seen again in the same block becomes canonical again", async () => {
    const [ev] = await s.sql<{ id: string; block_number: string }[]>`
      SELECT id::text, block_number::text FROM chain_events
       WHERE canonical AND name = 'ClaimPaid' ORDER BY block_number DESC LIMIT 1`;
    expect(ev).toBeDefined();
    if (!ev) return;
    // Simulate an event wrongly orphaned (as the old fork check did on an RPC error).
    await s.sql`UPDATE chain_events SET canonical = false, orphaned_at = now() WHERE id = ${ev.id}`;
    await s.sql`UPDATE chain_cursors SET last_block = ${(BigInt(ev.block_number) - 1n).toString()}`;
    await indexer.catchUp();
    const [after] = await s.sql<{ canonical: boolean; orphaned_at: Date | null }[]>`
      SELECT canonical, orphaned_at FROM chain_events WHERE id = ${ev.id}`;
    expect(after).toEqual({ canonical: true, orphaned_at: null });
  });
});

describe("provider SDK trusts its own chain configuration, not the API's", () => {
  it("refuses a lease that names a different escrow than the provider configured", async () => {
    const j = await fundedJob();
    await call("POST", `/v1/jobs/${j.jobId}/fund`, {
      token: st.agentToken,
      body: { txHash: j.txHash },
    });
    await pumpUntil(async () => (await jobStatus(j.jobId)).dispatch === "DISPATCHED", "dispatch");
    const misconfigured = createProvider({
      apiUrl: baseUrl,
      principalId: providerCreds.principalId,
      clientSecret: providerCreds.clientSecret,
      privateKey: s.accounts.providerP.privateKey,
      rpcUrl: s.rpcUrl,
      chainId: 31337,
      escrow: `0x${"11".repeat(20)}`,
      handler: async () => {
        throw new Error("the handler must not run");
      },
    });
    const out = await misconfigured.pollOnce();
    expect(out).toMatchObject({ kind: "refused", jobId: j.jobId, reasons: ["ESCROW_MISMATCH"] });
  });
});
