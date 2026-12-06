import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { ArtifactVault, fsBlobStore } from "@fedora/api/artifacts";
import { sha256Label } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ServiceManifest } from "@fedora/schemas";
import { Queue } from "bullmq";
import { type Account, type Address, erc20Abi, type Hex } from "viem";
import { expect } from "vitest";
import { type RunningFixture, startFixture } from "../../../fixtures/staging-app/src/index.ts";
import { API_SUITE_V1, suiteHash } from "../../../packages/profiles/src/index.ts";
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
  createDispatcher,
  createEventConsumer,
  createHandlers,
  createKeeper,
  EVALUATIONS_QUEUE,
  EVENTS_QUEUE,
  type QueueConfig,
  redisConnection,
} from "../src/index.ts";

/**
 * The whole platform on a private Anvil chain, for end-to-end tests (Step 5 and Step 6): API, Postgres,
 * Redis/BullMQ, staging fixture, indexer, outbox dispatcher, consumers, evaluator worker and keeper.
 * Platform "turns" are explicit (`turn()`), or run in the background with `runInBackground()`.
 */
export const CONFIRMATIONS = 1;

export interface PlatformOptions {
  /** HTTPS origin providers claim; mapped to `route` through DEV_PROVIDER_ROUTES. */
  origin?: string;
  /** Where the origin really is; defaults to the harness challenge server. */
  route?: string;
  /**
   * "in-process" (default): dispatcher, consumers, evaluator and keeper run inside the test and advance
   * with `turn()`. "external": only the chain and the indexer run here; the test starts the orchestrator
   * and evaluator as real processes (`processEnv`), e.g. to kill them (T-OP01).
   */
  workers?: "in-process" | "external";
  /** Extra API environment, e.g. EXPORT_ALLOW_LOCAL_HTTP for local evidence-export tests. */
  env?: Record<string, string>;
}

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  await new Promise((r) => srv.close(r));
  return port;
}

export async function startPlatform(o: PlatformOptions = {}) {
  const origin = o.origin ?? "https://provider-e2e.test";
  const masterKey = randomBytes(32).toString("hex");
  const fixture: RunningFixture = await startFixture();
  const endpoint = await providerEndpoint();
  const artifactDir = await mkdtemp(path.join(tmpdir(), "fedora-artifacts-"));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const s: Stack = await startStack({
    DEV_PROVIDER_ROUTES: JSON.stringify({ [origin]: o.route ?? endpoint.url }),
    PORT: String(port),
    PUBLIC_BASE_URL: baseUrl,
    ARTIFACT_DIR: artifactDir,
    ARTIFACT_MASTER_KEY: masterKey,
    ...o.env,
  });
  await s.app.listen({ port, host: "127.0.0.1" });
  const startBlock = await s.publicClient.getBlockNumber();

  async function call(
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    opts: { token?: string; body?: unknown; key?: string; headers?: Record<string, string> } = {},
  ) {
    const r = await s.app.inject({
      method,
      url,
      headers: {
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(method !== "GET" ? { "idempotency-key": opts.key ?? randomUUID() } : {}),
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
    const signature = await account.signMessage?.({ message: ch.body.message });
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

  // Platform runner (records qualification results).
  const { bootstrapPlatform } = await import("../../api/src/cli/bootstrap.ts");
  const runner = await bootstrapPlatform(s.sql);
  const platformToken = (
    await call("POST", "/v1/auth/token", {
      body: { principalId: runner.principalId, clientSecret: runner.clientSecret },
    })
  ).body.token as string;

  const queueCfg: QueueConfig = {
    connection: redisConnection(),
    prefix: `fedora-it-${randomBytes(4).toString("hex")}`,
  };
  const queues = [EVENTS_QUEUE, EVALUATIONS_QUEUE].map((n) => new Queue(n, { ...queueCfg }));
  const indexer = createIndexer({
    sql: s.sql,
    client: s.publicClient,
    chainId: 31337,
    escrow: s.escrow,
    confirmations: CONFIRMATIONS,
    startBlock,
  });
  const dispatcher = createDispatcher({ sql: s.sql, queue: queueCfg });
  const handlers = createHandlers({ queue: queueCfg });
  const inProcess = (o.workers ?? "in-process") === "in-process";
  const consumer = inProcess
    ? createEventConsumer({ sql: s.sql, queue: queueCfg, handlers: handlers.handlers })
    : null;
  const evaluator = createEvaluatorWorker({
    sql: s.sql,
    client: s.publicClient,
    artifacts: new ArtifactVault(Buffer.from(masterKey, "hex"), fsBlobStore(artifactDir)),
    escrow: s.escrow,
    chainId: 31337,
    privateKey: s.accounts.evaluator.privateKey,
    allowPrivateTargets: true,
    sandboxAllowRunc: true,
  });
  /** An independently operated evaluator (Step 15): the same code, its own key, run by the test. */
  const externalEvaluator = (privateKey: `0x${string}`) =>
    createEvaluatorWorker({
      sql: s.sql,
      client: s.publicClient,
      artifacts: new ArtifactVault(Buffer.from(masterKey, "hex"), fsBlobStore(artifactDir)),
      escrow: s.escrow,
      chainId: 31337,
      privateKey,
      allowPrivateTargets: true,
    });
  let evaluatorRun: ReturnType<typeof evaluator.start> | null = inProcess
    ? evaluator.start(queueCfg)
    : null;
  /** Takes the evaluator down (T-OP03); jobs then wait in the queue. */
  async function stopEvaluator() {
    await evaluatorRun?.close();
    evaluatorRun = null;
  }
  function startEvaluator() {
    evaluatorRun ??= evaluator.start(queueCfg);
  }
  const keeper = createKeeper({
    sql: s.sql,
    client: s.publicClient,
    account: s.accounts.deployer,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
  });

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

  async function drainedEvents() {
    await until(async () => {
      const c = await (queues[0] as Queue).getJobCounts("waiting", "active", "prioritized");
      return Object.values(c).every((n) => n === 0);
    }, "events queue to drain");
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
  let turning: Promise<void> = Promise.resolve();
  function turn(): Promise<void> {
    // Serialized, so a background pump and a test's explicit turns never interleave.
    const next = turning.then(async () => {
      await mine();
      await indexer.catchUp();
      if (!inProcess) return;
      while ((await dispatcher.publishOnce()) > 0) {}
      if (evaluatorRun) await drained();
      else await drainedEvents();
      await keeper.tick();
    });
    turning = next.catch(() => {});
    return next;
  }

  async function pumpUntil(cond: () => Promise<boolean>, what: string, maxTurns = 40) {
    for (let i = 0; i < maxTurns; i++) {
      if (await cond()) return;
      await turn();
    }
    throw new Error(`not reached after ${maxTurns} turns: ${what}`);
  }

  /** Runs platform turns (and any extra work, e.g. a provider poll) until the returned stop() is called. */
  function runInBackground(extra?: () => Promise<unknown>, intervalMs = 100) {
    let stopped = false;
    const errors: unknown[] = [];
    const loop = (async () => {
      while (!stopped) {
        try {
          await turn();
          if (extra) await extra();
        } catch (e) {
          errors.push(e);
        }
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    })();
    return {
      errors,
      async stop() {
        stopped = true;
        await loop;
      },
    };
  }

  const balance = (who: Address) =>
    s.publicClient.readContract({
      address: s.token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [who],
    });

  async function stop() {
    await evaluatorRun?.close();
    await consumer?.close();
    await handlers?.close();
    await dispatcher?.close();
    for (const q of queues) {
      await q.obliterate({ force: true }).catch(() => {});
      await q.close();
    }
    await fixture?.close();
    await endpoint?.close();
    await s?.stop();
    await rm(artifactDir, { recursive: true, force: true });
  }

  /** Environment for the real orchestrator and evaluator processes on this platform. */
  const processEnv: Record<string, string> = {
    DATABASE_URL: s.config.databaseUrl,
    REDIS_URL: process.env.REDIS_URL ?? "redis://127.0.0.1:56379",
    QUEUE_PREFIX: queueCfg.prefix as string,
    QDAY_RPC_URL: s.rpcUrl,
    CHAIN_ID: "31337",
    ESCROW_ADDRESS: s.escrow,
    KEEPER_PRIVATE_KEY: s.accounts.deployer.privateKey,
    EVALUATOR_PRIVATE_KEY: s.accounts.evaluator.privateKey,
    ARTIFACT_DIR: artifactDir,
    ARTIFACT_MASTER_KEY: masterKey,
    ALLOW_PRIVATE_TARGETS: "1",
  };

  return {
    s,
    origin,
    processEnv,
    stopEvaluator,
    startEvaluator,
    fixture,
    endpoint,
    artifactDir,
    baseUrl,
    masterKey,
    queueCfg,
    queues,
    indexer,
    dispatcher,
    handlers,
    consumer,
    evaluator,
    externalEvaluator,
    evaluatorRun,
    keeper,
    startBlock,
    platformToken,
    call,
    signIn,
    servicePrincipal,
    rpc,
    mine,
    until,
    drained,
    turn,
    pumpUntil,
    runInBackground,
    balance,
    stop,
  };
}

export type Platform = Awaited<ReturnType<typeof startPlatform>>;

export const referenceManifest = (
  p: Platform,
  ids: { serviceId: string; providerId: string },
  payout: Address,
): ServiceManifest => ({
  type: "fedora.service-manifest",
  schemaVersion: "1.0",
  serviceId: ids.serviceId,
  version: "1.0.0",
  providerId: ids.providerId,
  capability: "api_validation",
  endpoint: `${p.origin}/jobs`,
  inputSchemaRef: sha256Label("api-replay-v1-input"),
  outputSchemaRef: sha256Label("api-replay-v1-output"),
  evaluationProfile: "api-replay-v1",
  runtimeTier: "managed",
  payoutAddress: payout,
  priceBaseUnits: "1600000",
  maxRuntimeSeconds: 120,
  maxConcurrency: 10,
  dataClassMax: "public",
  retentionDays: 7,
  trainingOnCustomerData: false,
  modelConfigDeclared: null,
});

/** Provider P through the API: onboard, publish a signed manifest, record qualification, publish. */
export async function onboardProvider(p: Platform) {
  const { call, s } = p;
  const pAcct = s.accounts.providerP;
  const providerToken = await p.signIn(pAcct);
  expect(
    (
      await call("POST", "/v1/organizations", {
        token: providerToken,
        body: { name: "Ref", kind: "provider" },
      })
    ).status,
  ).toBe(201);
  const prov = await call("POST", "/v1/providers", {
    token: providerToken,
    body: { displayName: "Reference" },
  });
  const ch = await call("POST", `/v1/providers/${prov.body.id}/challenge`, {
    token: providerToken,
    body: { endpoint: `${p.origin}/jobs` },
  });
  p.endpoint.serve(ch.body.challengeId, ch.body.token);
  await call("POST", `/v1/providers/${prov.body.id}/challenge/${ch.body.challengeId}/verify`, {
    token: providerToken,
    body: {},
  });
  const svc = await call("POST", "/v1/services", {
    token: providerToken,
    body: { slug: "ref-api", capability: "api_validation" },
  });
  const m = referenceManifest(
    p,
    { serviceId: svc.body.id, providerId: prov.body.id },
    pAcct.address,
  );
  const v = await call("POST", `/v1/services/${svc.body.id}/versions`, {
    token: providerToken,
    body: {
      manifest: m,
      signature: await pAcct.signMessage?.({ message: { raw: serviceVersionHash(m) } }),
    },
  });
  expect(v.status).toBe(201);
  const svId = v.body.id as string;
  await qualifyAndPublish(p, providerToken, svId);
  return { providerToken, svId };
}

/** Records a qualification result as the platform runner (the job loop, not qualification, is under test). */
export async function recordQualification(p: Platform, qualificationId: string) {
  const r = await p.call("POST", `/v1/qualifications/${qualificationId}/result`, {
    token: p.platformToken,
    body: {
      status: "QUALIFIED",
      suiteHash: suiteHash(API_SUITE_V1),
      report: { trials: 1, validDeliveries: 1 },
    },
  });
  expect(r.status).toBe(200);
}

export async function qualifyAndPublish(p: Platform, providerToken: string, svId: string) {
  const ql = await p.call("POST", `/v1/service-versions/${svId}/qualifications`, {
    token: providerToken,
  });
  await recordQualification(p, ql.body.id);
  expect(
    (await p.call("POST", `/v1/service-versions/${svId}/publish`, { token: providerToken })).status,
  ).toBe(200);
}

/** Customer A: org, the fixture as approved target, an on-chain mandate for `svId`, a scoped agent principal. */
export async function setupCustomer(
  p: Platform,
  svId: string,
  caps = { totalCap: "20000000", perJobCap: "2000000" },
) {
  const { call, s } = p;
  const ownerToken = await p.signIn(s.accounts.ownerA);
  await call("POST", "/v1/organizations", {
    token: ownerToken,
    body: { name: "Customer", kind: "customer" },
  });
  const tgt = await call("POST", "/v1/targets", {
    token: ownerToken,
    body: {
      name: "staging fixture",
      baseUrl: p.fixture.baseUrl,
      revision: p.fixture.revision,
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
  const now = Math.floor(Date.now() / 1000);
  const prep = await call("POST", "/v1/mandates/prepare", {
    token: ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: now + 7 * 86_400,
      maxJobDuration: 900,
      totalCap: caps.totalCap,
      dailyCap: caps.totalCap,
      perJobCap: caps.perJobCap,
      depositBaseUnits: caps.totalCap,
      allowedServiceVersionIds: [svId],
    },
  });
  expect(prep.status).toBe(201);
  for (const tx of prep.body.transactions) await s.send("ownerA", tx);
  expect(
    (await call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: ownerToken })).body.status,
  ).toBe("ACTIVE");
  const vault = (
    await createChain(s.config, s.publicClient).predictVault(s.accounts.ownerA.address)
  ).toLowerCase() as Address;
  const agent = await p.servicePrincipal(ownerToken, [
    "quotes:create",
    "quotes:read",
    "jobs:prepare",
    "jobs:fund",
    "jobs:read",
  ]);
  return {
    ownerToken,
    targetId: tgt.body.id as string,
    mandateId: prep.body.mandateId as Hex,
    mandateRowId: prep.body.id as string,
    vault,
    agent,
  };
}

export type { Role };

/** Signs a quote's EIP-712 typed data as returned by the API. */
export async function signQuoteAs(
  p: Platform,
  quote: { typedData: Record<string, unknown> },
  signer: Role = "providerP",
): Promise<Hex> {
  const td = quote.typedData as { message: Record<string, string> };
  const big = [
    "workerFee",
    "evaluatorFee",
    "platformFee",
    "quoteExpiry",
    "deliveryDeadline",
    "reviewDeadline",
  ];
  const message = Object.fromEntries(
    Object.entries(td.message).map(([k, v]) => [k, big.includes(k) ? BigInt(v) : v]),
  );
  return p.s.accounts[signer].signTypedData?.({ ...td, message } as never) as Promise<Hex>;
}

/** The provider side of quoting: signs every quote waiting for its signature. */
export async function signPendingQuotes(p: Platform, providerToken: string) {
  const r = await p.call("GET", "/v1/provider/quotes?limit=10", { token: providerToken });
  for (const q of r.body?.data ?? []) {
    await p.call("POST", `/v1/quotes/${q.quoteId}/signature`, {
      token: providerToken,
      body: { signature: await signQuoteAs(p, q) },
    });
  }
}

/** The platform qualification runner: records QUALIFIED for every waiting run. */
export async function recordPendingQualifications(p: Platform): Promise<number> {
  const r = await p.call("GET", "/v1/qualifications", { token: p.platformToken });
  const waiting: { id: string }[] = r.body?.data ?? [];
  for (const q of waiting) await recordQualification(p, q.id);
  return waiting.length;
}

export interface Parties {
  agentToken: string;
  providerToken: string;
  svId: string;
  targetId: string;
  mandateId: Hex;
}

/** Quote → provider signature → prepared fundJob (not sent). */
export async function preparedJob(p: Platform, w: Parties, maxTotal = "2000000") {
  const q = await p.call("POST", "/v1/quotes", {
    token: w.agentToken,
    body: {
      serviceVersionId: w.svId,
      targetRef: w.targetId,
      suiteId: API_SUITE_V1.suiteId,
      mandateId: w.mandateId,
      maxTotalBaseUnits: maxTotal,
      requiredEvaluation: "api-replay-v1",
    },
  });
  expect(q.status, JSON.stringify(q.body)).toBe(202);
  const signed = await p.call("POST", `/v1/quotes/${q.body.quoteId}/signature`, {
    token: w.providerToken,
    body: { signature: await signQuoteAs(p, q.body) },
  });
  expect(signed.status, JSON.stringify(signed.body)).toBe(200);
  const prep = await p.call("POST", "/v1/jobs/prepare", {
    token: w.agentToken,
    body: { quoteId: q.body.quoteId, mandateId: w.mandateId },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(200);
  return {
    quote: q.body,
    quoteId: q.body.quoteId as string,
    jobId: q.body.jobId as Hex,
    tx: prep.body.transaction as { to: Address; data: Hex; value: string; chainId: number },
  };
}

/** A prepared job funded by the agent key and reported to the API. */
export async function fundedJob(p: Platform, w: Parties) {
  const j = await preparedJob(p, w);
  const txHash = await p.s.send("agentA", j.tx as never);
  const r = await p.call("POST", `/v1/jobs/${j.jobId}/fund`, {
    token: w.agentToken,
    body: { txHash },
  });
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  return { ...j, txHash };
}

export const jobView = async (p: Platform, token: string, jobId: Hex) =>
  (await p.call("GET", `/v1/jobs/${jobId}`, { token })).body;
