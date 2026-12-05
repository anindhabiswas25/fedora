import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fedoraVaultAbi, jobEscrowAbi, type QuoteMessage, quoteTypedData } from "@fedora/qday";
import {
  type Address,
  createWalletClient,
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  type Hex,
  http,
  type PublicClient,
} from "viem";
import { foundry } from "viem/chains";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import { referenceHandler } from "../../../providers/reference-api/src/index.ts";
import { createIndexer } from "../../indexer/src/index.ts";
import {
  CONFIRMATIONS,
  fundedJob,
  jobView,
  onboardProvider,
  type Parties,
  type Platform,
  preparedJob,
  setupCustomer,
  startPlatform,
} from "./platform.ts";

/**
 * Step 7 hardening on a private Anvil chain with the whole platform: the PRD §26 security and operations
 * scenarios and the §25 edge cases not already covered by earlier suites. Each test is a scenario run
 * against the real API, chain, indexer, queues, evaluator and keeper; the release report quotes them.
 */
const execFileP = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, "../../..");
let P: Platform;
let w: Parties;
let vault: Address;
let ownerToken: string;
let mandateRowId: string;
let provider: ReturnType<typeof createProvider>;
let providerPaused = false;

const receipt = async (jobId: Hex) =>
  (await P.call("GET", `/v1/jobs/${jobId}/receipt`, { token: w.agentToken })).body;
const settled = async (jobId: Hex) => {
  const r = await receipt(jobId);
  return r.final === true && r.claims.every((c: { paid: boolean }) => c.paid);
};
/** Platform turns, with the provider working when not paused, until `cond` holds. */
const runUntil = (cond: () => Promise<boolean>, what: string, turns = 60) =>
  P.pumpUntil(
    async () => {
      if (!providerPaused) await provider.pollOnce();
      return cond();
    },
    what,
    turns,
  );
const chainNow = async () => Number((await P.s.publicClient.getBlock()).timestamp);
const warpPast = async (deadline: number) => {
  await P.rpc("evm_increaseTime", [deadline - (await chainNow()) + 1]);
  await P.mine();
};
const agentWallet = () =>
  createWalletClient({ account: P.s.accounts.agentA, chain: foundry, transport: http(P.s.rpcUrl) });

beforeAll(async () => {
  P = await startPlatform();
  const prov = await onboardProvider(P);
  const cust = await setupCustomer(P, prov.svId);
  vault = cust.vault;
  ownerToken = cust.ownerToken;
  w = {
    agentToken: cust.agent.token,
    providerToken: prov.providerToken,
    svId: prov.svId,
    targetId: cust.targetId,
    mandateId: cust.mandateId,
  };
  mandateRowId = cust.mandateRowId;
  const sp = await P.servicePrincipal(prov.providerToken, ["provider:jobs", "jobs:read"]);
  provider = createProvider({
    apiUrl: P.baseUrl,
    principalId: sp.principalId,
    clientSecret: sp.clientSecret,
    privateKey: P.s.accounts.providerP.privateKey,
    rpcUrl: P.s.rpcUrl,
    chainId: 31337,
    escrow: P.s.escrow,
    handler: referenceHandler({ allowPrivate: true }),
  });
}, 180_000);

afterAll(async () => {
  await P?.stop();
});

// A failing test must not leave the provider paused for the next one.
beforeEach(() => {
  providerPaused = false;
});

describe("T-SEC01: cross-tenant job and artifact reads are 404 and audited", () => {
  it("another customer and an unrelated provider see nothing, and each attempt is audited", async () => {
    const job = await fundedJob(P, w);
    await runUntil(() => settled(job.jobId), "job settled");

    const ownerB = await P.signIn(P.s.accounts.ownerB);
    await P.call("POST", "/v1/organizations", {
      token: ownerB,
      body: { name: "B", kind: "customer" },
    });
    const provQ = await P.signIn(P.s.accounts.providerQ);
    await P.call("POST", "/v1/organizations", {
      token: provQ,
      body: { name: "Q", kind: "provider" },
    });
    const urls = [
      `/v1/jobs/${job.jobId}`,
      `/v1/jobs/${job.jobId}/receipt`,
      `/v1/jobs/${job.jobId}/artifacts`,
      `/v1/jobs/${job.jobId}/artifacts/results.json/url`,
    ];
    const missing = `0x${"ab".repeat(32)}`;
    for (const token of [ownerB, provQ]) {
      for (const url of urls) {
        const r = await P.call("GET", url, { token });
        expect(r.status, url).toBe(404);
        // Same answer as for a job that does not exist: no existence oracle.
        const none = await P.call("GET", url.replace(job.jobId, missing), { token });
        expect({ ...r.body, requestId: null }).toEqual({ ...none.body, requestId: null });
      }
      const list = await P.call("GET", "/v1/jobs?limit=100", { token });
      expect(list.body.data.map((j: { jobId: string }) => j.jobId)).not.toContain(job.jobId);
    }
    // Each denied read is in the caller's own audit trail, with the job it asked for.
    const auditB = await P.call("GET", "/v1/audit/events?decision=DENY&limit=100", {
      token: ownerB,
    });
    const denied = auditB.body.data.filter(
      (e: { reason: string; subject: string }) =>
        e.reason === "NOT_VISIBLE" && e.subject === job.jobId,
    );
    expect(denied).toHaveLength(urls.length);
    expect(denied[0]).toMatchObject({ action: "resource.access", decision: "DENY" });
    // The owner's trail is unaffected and B learns nothing about A.
    const auditA = await P.call("GET", "/v1/audit/events?decision=DENY&limit=100", {
      token: ownerToken,
    });
    expect(auditA.body.data.some((e: { reason: string }) => e.reason === "NOT_VISIBLE")).toBe(
      false,
    );
    // A presigned token in a path is a secret: it is never written to the audit trail.
    const bad = await P.call("GET", `/v1/jobs/${job.jobId}/artifacts/results.json/url`, {
      token: ownerB,
    });
    expect(JSON.stringify(bad.body)).not.toMatch(/token/i);
  });
});

describe("T-SEC06: hostile evidence uploads are refused before anything is stored", () => {
  it("traversal, archive, executable, oversized, mismatched, non-UTF-8 and non-JSON files are blocked", async () => {
    providerPaused = true;
    const job = await fundedJob(P, w);
    await P.pumpUntil(
      async () => (await jobView(P, w.agentToken, job.jobId)).dispatch === "DISPATCHED",
      "dispatched",
    );
    const sp = await P.servicePrincipal(w.providerToken, ["provider:jobs", "jobs:read"]);
    let lease: { jobId: Hex; leaseToken: string } | null = null;
    for (let i = 0; i < 10 && lease?.jobId !== job.jobId; i++) {
      const r = await P.call("POST", "/v1/provider/jobs/lease", { token: sp.token });
      if (r.status === 200) lease = r.body;
    }
    expect(lease?.jobId).toBe(job.jobId);
    const lh = { "fedora-lease": (lease as { leaseToken: string }).leaseToken };
    expect(
      (
        await P.call("POST", `/v1/provider/jobs/${job.jobId}/ack`, {
          token: sp.token,
          headers: lh,
          body: {},
        })
      ).status,
    ).toBe(200);

    const sha = (b: Uint8Array) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
    const declare = (
      files: { name: string; bytes: Uint8Array; mediaType?: string; size?: number }[],
    ) =>
      P.call("POST", `/v1/provider/jobs/${job.jobId}/artifacts`, {
        token: sp.token,
        headers: lh,
        body: {
          files: files.map((f) => ({
            name: f.name,
            sha256: sha(f.bytes),
            bytes: f.size ?? f.bytes.length,
            mediaType: f.mediaType ?? "application/json",
          })),
        },
      });
    const json = Buffer.from('{"ok":true}');
    // Names and types are refused at declaration: nothing gets an upload URL.
    for (const [name, mediaType, reason] of [
      ["../../etc/passwd", "text/plain", "INVALID_NAME"],
      ["a/b.json", "application/json", "INVALID_NAME"],
      ["..hidden.json", "application/json", "INVALID_NAME"],
      ["evidence.zip", "application/json", "REFUSED_FILE_TYPE"],
      ["bundle.tar.gz", "application/json", "REFUSED_FILE_TYPE"],
      ["run.sh", "text/plain", "REFUSED_FILE_TYPE"],
      ["page.html", "text/plain", "REFUSED_FILE_TYPE"],
      ["bomb.json", "application/zip", "REFUSED_MEDIA_TYPE"],
    ] as const) {
      const r = await declare([{ name, bytes: json, mediaType }]);
      expect([400, 422], `${name}: ${JSON.stringify(r.body)}`).toContain(r.status);
      expect(JSON.stringify(r.body), name).toMatch(
        new RegExp(`${reason}|pattern|VALIDATION_FAILED`),
      );
      expect(r.body.code).toBe("VALIDATION_FAILED");
    }
    expect((await declare([{ name: "big.json", bytes: json, size: 2 * 1024 * 1024 }])).status).toBe(
      400,
    );
    expect(
      (await declare(Array.from({ length: 17 }, (_, i) => ({ name: `f${i}.json`, bytes: json }))))
        .status,
    ).toBe(400);

    // Content is refused at upload: the declared hash binds the bytes, and the bytes must be what they claim.
    const zipBomb = Buffer.concat([Buffer.from("PK\x03\x04", "binary"), Buffer.alloc(4096, 0xff)]);
    const notUtf8 = Buffer.from([0xc3, 0x28, 0xa0, 0xa1]);
    const cases: [string, Buffer, string, Buffer | null, RegExp][] = [
      ["mismatch.json", json, "application/json", Buffer.from('{"ok":false}'), /EVIDENCE_MISMATCH/],
      ["archive.json", zipBomb, "application/json", null, /NOT_UTF8|INVALID_JSON/],
      ["binary.txt", notUtf8, "text/plain", null, /NOT_UTF8/],
      ["broken.json", Buffer.from("{not json"), "application/json", null, /INVALID_JSON/],
    ];
    const decl = await declare(
      cases.map(([name, bytes, mediaType]) => ({ name, bytes, mediaType })),
    );
    expect(decl.status, JSON.stringify(decl.body)).toBe(200);
    for (const [name, bytes, , sent, why] of cases) {
      const url = decl.body.files.find((f: { name: string }) => f.name === name)
        .uploadUrl as string;
      const r = await fetch(url, { method: "PUT", body: sent ?? bytes });
      expect(r.status, name).toBeGreaterThanOrEqual(400);
      expect(await r.text(), name).toMatch(why);
    }
    const oversized = await fetch(
      decl.body.files.find((f: { name: string }) => f.name === "broken.json").uploadUrl,
      { method: "PUT", body: Buffer.alloc(1024 * 1024 + 1, 0x20) },
    );
    expect(oversized.status).toBe(413);

    // None of them is VERIFIED, nothing was written to the store, and a delivery naming them is refused.
    const stored = await P.s.sql<{ status: string }[]>`
      SELECT a.status FROM artifacts a JOIN jobs j ON j.id = a.job_row_id WHERE j.job_id = ${job.jobId}`;
    expect(stored.every((a) => a.status === "PENDING_UPLOAD")).toBe(true);
    const onDisk = await readdir(path.join(P.artifactDir), { recursive: true }).catch(() => []);
    expect(onDisk.filter((f) => String(f).includes(job.jobId.slice(2, 18)))).toEqual([]);
    const deliver = await P.call("POST", `/v1/provider/jobs/${job.jobId}/delivery`, {
      token: sp.token,
      headers: lh,
      body: {
        manifest: {
          type: "fedora.evidence-manifest",
          schemaVersion: "1.0",
          jobId: job.jobId,
          attemptId: (lease as unknown as { attemptId: string }).attemptId,
          termsHash: job.quote.termsHash,
          files: [
            {
              name: "archive.json",
              sha256: sha(zipBomb),
              bytes: zipBomb.length,
              mediaType: "application/json",
            },
          ],
        },
      },
    });
    expect(deliver.status).toBeGreaterThanOrEqual(400);
    expect(
      await P.s.publicClient
        .readContract({
          address: P.s.escrow,
          abi: jobEscrowAbi,
          functionName: "getJob",
          args: [job.jobId],
        })
        .then((j) => Number(j.status)),
    ).toBe(1); // still FUNDED: nothing committed

    // The job then expires into a full refund.
    await warpPast(Number((await jobView(P, w.agentToken, job.jobId)).deliveryDeadline));
    await P.pumpUntil(() => settled(job.jobId), "refund after hostile upload");
    expect((await receipt(job.jobId)).status).toBe("EXPIRED");
    providerPaused = false;
  });
});

describe("T-OP02: a stale RPC never makes a job funded early", () => {
  it("an indexer on a lagging node does not see the funding; the confirmed node does", async () => {
    providerPaused = true;
    const j = await preparedJob(P, w);
    const txHash = await P.s.send("agentA", j.tx as never);
    await P.call("POST", `/v1/jobs/${j.jobId}/fund`, { token: w.agentToken, body: { txHash } });
    const fundedAt = (await P.s.publicClient.getTransactionReceipt({ hash: txHash })).blockNumber;
    for (let i = 0; i < CONFIRMATIONS + 2; i++) await P.mine();

    // A node that is behind: it reports a head just before the funding block (and serves no newer blocks).
    const stale = new Proxy(P.s.publicClient, {
      get(target, prop, recv) {
        if (prop === "getBlockNumber") return async () => fundedAt - 1n;
        return Reflect.get(target, prop, recv);
      },
    }) as PublicClient;
    const lagging = createIndexer({
      sql: P.s.sql,
      client: stale,
      chainId: 31337,
      escrow: P.s.escrow,
      confirmations: CONFIRMATIONS,
      startBlock: P.startBlock,
    });
    await lagging.catchUp();
    expect((await jobView(P, w.agentToken, j.jobId)).status).toBe("FUNDING_PENDING");
    const outbox = await P.s
      .sql`SELECT 1 FROM outbox WHERE type = 'job.funded' AND payload->>'jobId' = ${j.jobId}`;
    expect(outbox).toHaveLength(0); // nothing to dispatch

    // The confirmed node (viem caches the head for a few seconds, so give it a few turns).
    await P.pumpUntil(
      async () => (await jobView(P, w.agentToken, j.jobId)).status === "FUNDED",
      "funded once the confirmed node is used",
      20,
    );

    // Leave it to expire so it does not linger.
    await warpPast(j.quote.deliveryDeadline);
    await P.pumpUntil(() => settled(j.jobId), "stale-RPC job refunded");
    providerPaused = false;
  });
});

describe("T-OP03: evaluator unavailable → no accept, then expiry and refund", () => {
  it("a delivered job without an evaluator is never accepted and refunds in full", async () => {
    await P.stopEvaluator();
    const job = await fundedJob(P, w);
    const before = await P.balance(vault);
    await runUntil(
      async () => (await jobView(P, w.agentToken, job.jobId)).status === "SUBMITTED",
      "submitted",
    );
    for (let i = 0; i < 3; i++) await P.turn();
    expect((await jobView(P, w.agentToken, job.jobId)).status).toBe("SUBMITTED");
    expect(
      await P.s
        .sql`SELECT 1 FROM evaluations e JOIN jobs j ON j.id = e.job_row_id WHERE j.job_id = ${job.jobId}`,
    ).toHaveLength(0);

    // Nobody else can stand in for the evaluator: a verdict signed by the provider is refused on-chain.
    const onchain = await P.s.publicClient.readContract({
      address: P.s.escrow,
      abi: jobEscrowAbi,
      functionName: "getJob",
      args: [job.jobId],
    });
    const verdict = {
      jobId: job.jobId,
      evidenceHash: onchain.evidenceHash,
      decision: 1,
      reasonHash: `0x${"00".repeat(32)}` as Hex,
      validUntil: BigInt(onchain.reviewDeadline),
    };
    const forged = await P.s.accounts.providerP.signTypedData?.({
      domain: { name: "Fedora", version: "1", chainId: 31337, verifyingContract: P.s.escrow },
      types: {
        Verdict: [
          { name: "jobId", type: "bytes32" },
          { name: "evidenceHash", type: "bytes32" },
          { name: "decision", type: "uint8" },
          { name: "reasonHash", type: "bytes32" },
          { name: "validUntil", type: "uint64" },
        ],
      },
      primaryType: "Verdict",
      message: verdict,
    });
    await expect(
      P.s.publicClient.simulateContract({
        address: P.s.escrow,
        abi: jobEscrowAbi,
        functionName: "settle",
        args: [job.jobId, verdict, forged as Hex],
        account: P.s.accounts.providerP,
      }),
    ).rejects.toThrow();

    await warpPast(Number(onchain.reviewDeadline));
    await P.pumpUntil(() => settled(job.jobId), "expired and refunded", 30);
    const r = await receipt(job.jobId);
    expect(r.status).toBe("EXPIRED");
    expect(r.claims).toEqual([expect.objectContaining({ role: "refund", paid: true })]);
    expect((await P.balance(vault)) - before).toBe(2_000_000n);

    // A late evaluator changes nothing.
    P.startEvaluator();
    for (let i = 0; i < 3; i++) await P.turn();
    expect((await receipt(job.jobId)).status).toBe("EXPIRED");
  });
});

describe("incident switch: PAUSE_NEW_JOBS", () => {
  it("refuses new quotes and funding preparation with a reason, and audits it; nothing else changes", async () => {
    const signed = await preparedJob(P, w); // quoted and prepared before the pause
    const paused = await P.s.appWithConfig({ pauseNewJobs: true });
    const send = async (url: string, body: object) => {
      const r = await paused.inject({
        method: "POST",
        url,
        headers: {
          authorization: `Bearer ${w.agentToken}`,
          "idempotency-key": crypto.randomUUID(),
        },
        payload: body,
      });
      return { status: r.statusCode, body: JSON.parse(r.body) };
    };
    const q = await send("/v1/quotes", {
      serviceVersionId: w.svId,
      targetRef: w.targetId,
      suiteId: "api-suite-v1",
      mandateId: w.mandateId,
      maxTotalBaseUnits: "2000000",
      requiredEvaluation: "api-replay-v1",
    });
    expect(q.status).toBe(422);
    expect(q.body).toMatchObject({
      code: "NO_ELIGIBLE_SERVICE",
      details: { reasons: ["PLATFORM_PAUSED"] },
    });
    const prep = await send("/v1/jobs/prepare", {
      quoteId: signed.quoteId,
      mandateId: w.mandateId,
    });
    expect(prep.status).toBe(422);
    expect(prep.body.details.reasons).toEqual(["PLATFORM_PAUSED"]);
    const audit = await P.call("GET", "/v1/audit/events?decision=DENY&limit=100", {
      token: ownerToken,
    });
    expect(
      audit.body.data.filter((e: { reason: string }) => e.reason === "PLATFORM_PAUSED"),
    ).toHaveLength(2);
    // Reads still work while paused.
    const read = await paused.inject({
      method: "GET",
      url: `/v1/quotes/${signed.quoteId}`,
      headers: { authorization: `Bearer ${w.agentToken}` },
    });
    expect(read.statusCode).toBe(200);
  });
});

describe("§25: late submission", () => {
  it("submit after the delivery deadline reverts; the job expires and the provider is not paid", async () => {
    providerPaused = true;
    const job = await fundedJob(P, w);
    await P.pumpUntil(
      async () => (await jobView(P, w.agentToken, job.jobId)).status === "FUNDED",
      "funded",
    );
    await warpPast(job.quote.deliveryDeadline);
    const provBefore = await P.balance(P.s.accounts.providerP.address);
    await expect(
      P.s.publicClient.simulateContract({
        address: P.s.escrow,
        abi: jobEscrowAbi,
        functionName: "submit",
        args: [job.jobId, `0x${"11".repeat(32)}`],
        account: P.s.accounts.providerP,
      }),
    ).rejects.toThrow(/DeadlinePassed/);
    providerPaused = false;
    await runUntil(() => settled(job.jobId), "late job refunded");
    expect((await receipt(job.jobId)).status).toBe("EXPIRED");
    expect(await P.balance(P.s.accounts.providerP.address)).toBe(provBefore);
  });
});

describe("T-OP04: backend offline → direct on-chain expire and claim", () => {
  it("scripts/recover-onchain.sh refunds with nothing but cast, an RPC and a gas key", async () => {
    providerPaused = true;
    const job = await fundedJob(P, w);
    await P.pumpUntil(
      async () => (await jobView(P, w.agentToken, job.jobId)).status === "FUNDED",
      "funded",
    );
    // From here on no Fedora component runs: no turns, no API calls. The script gets a bare environment.
    const env = {
      PATH: process.env.PATH as string,
      RPC_URL: P.s.rpcUrl,
      ESCROW_ADDRESS: P.s.escrow,
      PRIVATE_KEY: P.s.accounts.ownerB.privateKey, // anyone: it only pays gas
    };
    const run = (...args: string[]) =>
      execFileP(path.join(ROOT, "scripts/recover-onchain.sh"), [job.jobId, ...args], { env }).then(
        (r) => ({ code: 0, out: r.stdout }),
        (e) => ({ code: e.code as number, out: `${e.stdout}${e.stderr}` }),
      );
    const s1 = await run("status");
    expect(s1.out).toMatch(/status\s+FUNDED/);
    const early = await run("all");
    expect(early.code).toBe(2);
    expect(early.out).toMatch(/not yet; the delivery deadline is in \d+s/);

    await warpPast(job.quote.deliveryDeadline);
    const before = await P.balance(vault);
    const done = await run("all");
    expect(done.code, done.out).toBe(0);
    expect(done.out).toMatch(/expired\s+tx 0x[0-9a-f]{64}/);
    expect(done.out).toMatch(new RegExp(`claimed\\s+2000000 base units to ${vault}`, "i"));
    expect((await P.balance(vault)) - before).toBe(2_000_000n);
    const again = await run("all");
    expect(again.code).toBe(2);
    expect((await run("status")).out).toMatch(/status\s+EXPIRED/);

    // When the backend returns, it reconciles from the chain: the receipt shows the refund the script paid.
    await P.pumpUntil(() => settled(job.jobId), "backend caught up", 5);
    const r = await receipt(job.jobId);
    expect(r.status).toBe("EXPIRED");
    expect(r.claims[0]).toMatchObject({ role: "refund", paid: true });
    const sent = await P.s
      .sql`SELECT 1 FROM keeper_txs k JOIN jobs j ON j.id = k.job_row_id WHERE j.job_id = ${job.jobId}`;
    expect(sent).toHaveLength(0); // the keeper never sent anything for this job
    providerPaused = false;
  });
});

describe("T-SEC04: a leaked agent key cannot withdraw or exceed the mandate; revocation works", () => {
  const vaultCall = async (functionName: string, args: unknown[]) =>
    P.s.publicClient.simulateContract({
      address: vault,
      abi: fedoraVaultAbi,
      functionName: functionName as never,
      args: args as never,
      account: P.s.accounts.agentA,
    });
  /** A real fundJob for a valid quote, with the quote altered and re-signed by `signer`. */
  const alteredFunding = async (
    change: (q: QuoteMessage) => QuoteMessage,
    signer = P.s.accounts.providerP,
  ) => {
    const j = await preparedJob(P, w);
    const [quote] = decodeFunctionData({ abi: fedoraVaultAbi, data: j.tx.data })
      .args as unknown as [QuoteMessage, Hex];
    const q = change(quote);
    const sig = (await signer.signTypedData?.(quoteTypedData(31337, q) as never)) as Hex;
    return { j, q, sig };
  };

  it("cannot withdraw, move tokens, or change its own mandate", async () => {
    await expect(vaultCall("withdrawAvailable", [1n])).rejects.toThrow(/NotOwner/);
    await expect(vaultCall("revokeMandate", [w.mandateId])).rejects.toThrow(/NotOwner/);
    await expect(
      P.s.publicClient.simulateContract({
        address: P.s.token,
        abi: erc20Abi,
        functionName: "transferFrom",
        args: [vault, P.s.accounts.agentA.address, 1n],
        account: P.s.accounts.agentA,
      }),
    ).rejects.toThrow();
  });

  it("even with a colluding provider, cannot fund above the per-job cap or pay an unapproved provider", async () => {
    const before = await P.balance(vault);
    const over = await alteredFunding((q) => ({ ...q, workerFee: 4_000_000n }));
    await expect(vaultCall("fundJob", [over.q, over.sig])).rejects.toThrow(/PerJobCapExceeded/);
    // Sent for real (no simulation): mined and reverted, nothing moved.
    const hash = await agentWallet().sendTransaction({
      to: vault,
      data: encodeFunctionData({
        abi: fedoraVaultAbi,
        functionName: "fundJob",
        args: [over.q, over.sig],
      }),
      gas: 600_000n,
    });
    expect((await P.s.publicClient.waitForTransactionReceipt({ hash })).status).toBe("reverted");
    const self = await alteredFunding(
      (q) => ({ ...q, provider: P.s.accounts.agentA.address }),
      P.s.accounts.agentA,
    );
    await expect(vaultCall("fundJob", [self.q, self.sig])).rejects.toThrow(/TupleNotAllowed/);
    expect(await P.balance(vault)).toBe(before);
  });

  let active: Awaited<ReturnType<typeof fundedJob>>;
  it("parallel funding in one block cannot exceed the mandate's total cap", async () => {
    providerPaused = true;
    active = await fundedJob(P, w); // stays active through the revocation test below
    const reserved = () =>
      P.s.publicClient.readContract({
        address: vault,
        abi: fedoraVaultAbi,
        functionName: "cumulativeReserved",
        args: [w.mandateId],
      });
    const m = await P.s.publicClient.readContract({
      address: vault,
      abi: fedoraVaultAbi,
      functionName: "getMandate",
      args: [w.mandateId],
    });
    const left = m.totalCap - (await reserved());
    const fits = Number(left / 2_000_000n);
    const jobs = [];
    for (let i = 0; i < fits + 2; i++) jobs.push(await preparedJob(P, w));
    await P.rpc("evm_setAutomine", [false]);
    const hashes: Hex[] = [];
    try {
      for (const j of jobs)
        hashes.push(
          await agentWallet().sendTransaction({ to: j.tx.to, data: j.tx.data, gas: 900_000n }),
        );
      await P.mine();
    } finally {
      await P.rpc("evm_setAutomine", [true]);
    }
    const receipts = await Promise.all(
      hashes.map((hash) => P.s.publicClient.waitForTransactionReceipt({ hash })),
    );
    expect(new Set(receipts.map((r) => r.blockNumber)).size).toBe(1); // all in one block
    expect(receipts.filter((r) => r.status === "success")).toHaveLength(fits);
    expect(receipts.filter((r) => r.status === "reverted")).toHaveLength(2);
    expect(await reserved()).toBe(m.totalCap);
  });

  it("revocation stops new funding at once; a job funded before it still settles and pays", async () => {
    const pending = await preparedJob(P, w).catch(() => null); // may already be refused: cap is spent
    const rev = await P.call("POST", `/v1/mandates/${mandateRowId}/revoke`, { token: ownerToken });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    for (const tx of rev.body.transactions) await P.s.send("ownerA", tx);
    expect(
      (await P.call("POST", `/v1/mandates/${mandateRowId}/sync`, { token: ownerToken })).body
        .status,
    ).toBe("REVOKED");
    if (pending)
      await expect(
        vaultCall(
          "fundJob",
          decodeFunctionData({ abi: fedoraVaultAbi, data: pending.tx.data })
            .args as unknown as unknown[],
        ),
      ).rejects.toThrow(/MandateInactive/);
    const q = await P.call("POST", "/v1/quotes", {
      token: w.agentToken,
      body: {
        serviceVersionId: w.svId,
        targetRef: w.targetId,
        suiteId: "api-suite-v1",
        mandateId: w.mandateId,
        maxTotalBaseUnits: "2000000",
        requiredEvaluation: "api-replay-v1",
      },
    });
    expect(q.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(q.body)).toMatch(/MANDATE/);

    providerPaused = false;
    await runUntil(() => settled(active.jobId), "active job settled after revocation", 120);
    const r = await receipt(active.jobId);
    expect(r.status).toBe("COMPLETED");
    expect(r.claims.map((c: { role: string }) => c.role).sort()).toEqual([
      "evaluator",
      "platform",
      "provider",
    ]);
  }, 120_000);
});

describe("release gate: platform accounting matches the chain", () => {
  it("every recorded claim equals JobEscrow's credit and payment, and the escrow holds exactly what it owes", async () => {
    await P.pumpUntil(
      async () => {
        const [o] = await P.s.sql<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM claims WHERE credited > paid`;
        return o?.n === 0;
      },
      "all claims paid",
      120,
    );
    const claims = await P.s.sql<
      { job_id: Hex; beneficiary: Address; credited: string; paid: string }[]
    >`
      SELECT j.job_id, c.beneficiary, c.credited::text, c.paid::text FROM claims c JOIN jobs j ON j.id = c.job_row_id`;
    expect(claims.length).toBeGreaterThan(10);
    for (const c of claims) {
      const owed = await P.s.publicClient.readContract({
        address: P.s.escrow,
        abi: jobEscrowAbi,
        functionName: "claimable",
        args: [c.job_id, c.beneficiary],
      });
      expect(owed).toBe(0n);
      expect(c.paid).toBe(c.credited);
    }
    const liabilities = await P.s.publicClient.readContract({
      address: P.s.escrow,
      abi: jobEscrowAbi,
      functionName: "totalLiabilities",
    });
    const [open] = await P.s.sql<{ sum: string | null }[]>`
      SELECT sum((a.price->>'worker')::numeric + (a.price->>'evaluator')::numeric + (a.price->>'platform')::numeric)::text AS sum
        FROM jobs j JOIN LATERAL (SELECT agreement->'price' AS price FROM quotes WHERE id = j.quote_id) a ON true
       WHERE j.status IN ('FUNDED', 'SUBMITTED')`;
    expect(liabilities).toBe(BigInt(open?.sum ?? "0"));
    expect(await P.balance(P.s.escrow)).toBe(liabilities);
  }, 180_000);
});
