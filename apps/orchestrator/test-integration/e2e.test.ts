import { randomBytes, randomUUID } from "node:crypto";
import { fsBlobStore } from "@fedora/api/artifacts";
import { jobEscrowAbi, quoteFromAgreement } from "@fedora/qday";
import { type Address, encodeFunctionData, erc20Abi, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunningFixture } from "../../../fixtures/staging-app/src/index.ts";
import { API_SUITE_V1 } from "../../../packages/profiles/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  startTelemetry,
  stopTelemetry,
} from "../../../packages/telemetry/src/index.ts";
import { referenceHandler } from "../../../providers/reference-api/src/index.ts";
import { createChain } from "../../api/src/chain.ts";
import type { Role, Stack } from "../../api/test-integration/harness.ts";
import { buildAuditExport, createIndexer } from "../../indexer/src/index.ts";
import { consumeOnce, EVENTS_QUEUE, type EventEnvelope } from "../src/index.ts";
import {
  CONFIRMATIONS,
  onboardProvider,
  type Platform,
  setupCustomer,
  startPlatform,
} from "./platform.ts";

/**
 * Step 5 exit gate on a private Anvil chain (live Aevum waits on faucet funding):
 *   (a) accepted job: fund → confirmed index → dispatch → SDK provider runs the reference worker →
 *       presigned upload → delivery → submit → evaluator replays and signs → keeper relays settle →
 *       keeper pays provider, evaluator and platform → receipt with every tx hash
 *   (b) timeout refund: nobody delivers → keeper expires after the deadline → refund paid to the vault
 *   API-T02 duplicates and replays, API-T05 202 + status recovery, API-T06 fake tx hash never funds,
 *   and the reorg rule: dispatch stops when canonical funding disappears.
 * The platform itself is set up by ./platform.ts (shared with the Step 6 CLI test).
 */
let P: Platform;
let s: Stack;
let fixture: RunningFixture;
let artifactDir: string;
let baseUrl: string;
let indexer: Platform["indexer"];
let dispatcher: Platform["dispatcher"];
let keeper: Platform["keeper"];
let provider: ReturnType<typeof createProvider>;
let providerCreds: { principalId: string; clientSecret: string };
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

const call: Platform["call"] = (...a) => P.call(...a);
const servicePrincipal: Platform["servicePrincipal"] = (...a) => P.servicePrincipal(...a);
const rpc: Platform["rpc"] = (...a) => P.rpc(...a);
const mine = () => P.mine();
const drained = () => P.drained();
const signIn: Platform["signIn"] = (...a) => P.signIn(...a);
const turn = () => P.turn();
const pumpUntil: Platform["pumpUntil"] = (...a) => P.pumpUntil(...a);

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

// Plan Step 16: every in-process component records spans here, as an OTLP exporter would receive them.
const spans = new InMemorySpanExporter();

beforeAll(async () => {
  startTelemetry({
    service: "e2e",
    spanProcessors: [new SimpleSpanProcessor({ exporter: spans })],
    env: {},
  });
  P = await startPlatform();
  ({ s, fixture, artifactDir, baseUrl, indexer, dispatcher, keeper, startBlock } = P);
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  st.svId = prov.svId;
  const providerSp = await servicePrincipal(st.providerToken, ["provider:jobs", "jobs:read"]);
  providerCreds = providerSp;
  const cust = await setupCustomer(P, st.svId);
  st.ownerToken = cust.ownerToken;
  st.targetId = cust.targetId;
  st.mandateId = cust.mandateId;
  st.vault = cust.vault;
  st.agentToken = cust.agent.token;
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
  await stopTelemetry();
  await P?.stop();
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

describe("Step 16: the audit export reconciles with the chain", () => {
  const exportNow = (
    sql: Parameters<typeof buildAuditExport>[0]["sql"] = s.sql,
    atBlock?: bigint,
  ) =>
    buildAuditExport({
      sql,
      client: s.publicClient,
      chainId: 31337,
      escrow: s.escrow,
      fromBlock: startBlock,
      confirmations: CONFIRMATIONS,
      now: () => new Date("2026-12-07T00:00:00Z"),
      ...(atBlock !== undefined ? { atBlock } : {}),
    });

  it("matches every funding, payout and refund, including an expiry and a reorged job", async () => {
    await mine();
    await indexer.catchUp();
    const { doc, sha256 } = await exportNow();
    expect(doc.discrepancies).toEqual([]);
    expect(doc.ok).toBe(true);
    expect(sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
    const statuses = doc.jobs.map((j) => j.status);
    expect(statuses).toContain("COMPLETED");
    expect(statuses).toContain("EXPIRED");
    expect(statuses).toContain("FUNDED"); // the last test leaves one job open
    const expired = doc.jobs.find((j) => j.status === "EXPIRED");
    expect(expired).toMatchObject({ settlement: "EXPIRED_REFUND", refunded: "2000000" });
    expect(expired?.claims).toEqual([
      expect.objectContaining({
        beneficiary: st.vault.toLowerCase(),
        credited: "2000000",
        paid: "2000000",
        claimable: "0",
      }),
    ]);
    // Every job on chain is one the platform quoted; the reorged job never reached the chain.
    expect(doc.jobs.every((j) => j.jobRowId !== null)).toBe(true);
    expect(doc.pendingFunding).toBeGreaterThan(0);
    const fundings = doc.transfers.filter((t) => t.kind === "FUNDING");
    expect(fundings).toHaveLength(doc.jobs.length);
    expect(doc.transfers.every((t) => t.kind === "FUNDING" || t.kind === "CLAIM_PAYOUT")).toBe(
      true,
    );
    // Liabilities: the open job's total, nothing else; no surplus.
    const open = doc.jobs.filter((j) => j.settlement === "OPEN");
    const openTotal = open.reduce((a, j) => a + BigInt(j.fees.total), 0n);
    expect(doc.totals.totalLiabilities).toBe(openTotal.toString());
    expect(doc.totals.expectedLiabilities).toBe(doc.totals.totalLiabilities);
    expect(doc.totals.escrowBalance).toBe(doc.totals.totalLiabilities);
    expect(BigInt(doc.totals.fundedIn) - BigInt(doc.totals.paidOut)).toBe(openTotal);
    // Reproducible: the same snapshot gives the same bytes.
    const again = await exportNow(s.sql, BigInt(doc.range.toBlock));
    expect(again.sha256).toBe(sha256);
  });

  it("a token sent to the escrow directly is reported as an uncredited deposit, not a liability", async () => {
    const stray = await s.send("ownerB", {
      to: s.token,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [s.escrow, 1234n],
      }),
    } as never);
    await mine();
    await indexer.catchUp();
    // Pinned at the deposit's block: the indexer has no escrow event to advance its cursor for.
    const at = (await s.publicClient.getTransactionReceipt({ hash: stray })).blockNumber;
    const { doc } = await exportNow(s.sql, at);
    expect(doc.ok).toBe(true);
    expect(doc.transfers.filter((t) => t.kind === "UNCREDITED_DEPOSIT")).toEqual([
      expect.objectContaining({ amount: "1234", from: s.accounts.ownerB.address.toLowerCase() }),
    ]);
    expect(doc.totals.uncreditedSurplus).toBe("1234");
  });

  it("a database that disagrees with the chain is caught, job by job", async () => {
    const tampered = await s.sql
      .begin(async (tx) => {
        const { doc } = await exportNow(tx);
        const expired = doc.jobs.find((j) => j.status === "EXPIRED")!;
        const completed = doc.jobs.find((j) => j.status === "COMPLETED")!;
        await tx`UPDATE jobs SET status = 'COMPLETED' WHERE job_id = ${expired.jobId}`;
        await tx`UPDATE claims SET paid = paid - 1
                  WHERE job_row_id = (SELECT id FROM jobs WHERE job_id = ${completed.jobId})
                    AND beneficiary = ${completed.provider}`;
        await tx`UPDATE jobs SET funded_tx = ${`0x${"ab".repeat(32)}`} WHERE job_id = ${completed.jobId}`;
        const r = await exportNow(tx, BigInt(doc.range.toBlock));
        throw Object.assign(new Error("rollback"), { result: { r, expired, completed } });
      })
      .catch((e) => e.result);
    const { r, expired, completed } = tampered;
    expect(r.doc.ok).toBe(false);
    const codes = r.doc.discrepancies.map((d: any) => `${d.code}:${d.jobId}`).sort();
    expect(codes).toEqual(
      [
        `DB_CLAIM_MISMATCH:${completed.jobId}`,
        `DB_STATUS_MISMATCH:${expired.jobId}`,
        `DB_TX_MISMATCH:${completed.jobId}`,
      ].sort(),
    );
    // The rollback left the real database reconciled.
    expect((await exportNow()).doc.ok).toBe(true);
  });
});

describe("Step 16: OpenTelemetry correlates one job across every process", () => {
  it("the API, indexer, consumers, evaluator and keeper all tag the same job id and its tx hashes", async () => {
    const [done] = await s.sql<
      { job_id: string; quote_id: string; funded_tx: string; final_tx: string }[]
    >`
      SELECT job_id, quote_id, funded_tx, final_tx FROM jobs WHERE status = 'COMPLETED' ORDER BY created_at LIMIT 1`;
    expect(done).toBeDefined();
    const all = spans.getFinishedSpans();
    const mine = all.filter((x) => x.attributes["fedora.job_id"] === done!.job_id);
    const names = new Set(mine.map((x) => x.name));
    expect(
      [...names].some((n) => n.startsWith("POST /v1/quotes") || n.startsWith("GET /v1/jobs")),
    ).toBe(true);
    expect(names).toContain("indexer.project_job");
    expect([...names].some((n) => n.startsWith("consume job."))).toBe(true);
    expect(names).toContain("evaluator.evaluate");
    expect(names).toContain("keeper.settle");
    expect(names).toContain("keeper.claim");
    const txs = new Set(mine.map((x) => x.attributes["fedora.tx_hash"]).filter(Boolean));
    expect(txs).toContain(done!.funded_tx);
    expect(txs).toContain(done!.final_tx);
    // The quote that became this job is linked by its quote id from the first request on.
    expect(
      all.some(
        (x) => x.name === "POST /v1/quotes" && x.attributes["fedora.quote_id"] === done!.quote_id,
      ),
    ).toBe(true);
    const ev = mine.find(
      (x) => x.name === "evaluator.evaluate" && x.attributes["fedora.decision"] === "ACCEPT",
    );
    expect(ev?.attributes["fedora.evaluator"]).toBe(s.accounts.evaluator.address.toLowerCase());
  });

  it("no span carries a bearer token, a client secret or a private key", () => {
    const dump = JSON.stringify(
      spans.getFinishedSpans().map((x) => [x.name, x.attributes, x.events]),
    );
    expect(dump).not.toMatch(/Bearer|clientSecret|privateKey|eyJ[A-Za-z0-9_-]{10,}/);
    for (const k of Object.values(s.accounts)) {
      expect(dump).not.toContain((k as { privateKey: string }).privateKey.slice(2));
    }
  });
});
