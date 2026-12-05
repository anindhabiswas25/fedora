import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import { jobEscrowAbi } from "@fedora/qday";
import { Queue } from "bullmq";
import type { Address, Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import { referenceHandler } from "../../../providers/reference-api/src/index.ts";
import { EVALUATIONS_QUEUE } from "../src/index.ts";
import {
  fundedJob,
  onboardProvider,
  type Parties,
  type Platform,
  setupCustomer,
  startPlatform,
} from "./platform.ts";

/**
 * T-OP01: kill the queue consumers mid-job, repeatedly, and recover without duplicate settlement.
 *
 * The orchestrator (outbox dispatcher, event consumers, keeper) and the evaluator worker run as real
 * processes started from their production entry points. While a batch of funded jobs flows through, a
 * chaos loop SIGKILLs them at random moments (aiming at the evaluator while it is mid-evaluation) and
 * restarts them. Afterwards every job must be settled exactly once and every beneficiary paid exactly once,
 * with platform records equal to the chain.
 */
const ROOT = path.resolve(import.meta.dirname, "../../..");
const JOBS = 6;
const KILLS = Number(process.env.CHAOS_KILLS ?? 10);
let P: Platform;
let w: Parties;
let vault: Address;
let provider: ReturnType<typeof createProvider>;
const log: string[] = [];

type Proc = { name: "orchestrator" | "evaluator"; child: ChildProcess | null; starts: number };
const procs: Record<Proc["name"], Proc> = {
  orchestrator: { name: "orchestrator", child: null, starts: 0 },
  evaluator: { name: "evaluator", child: null, starts: 0 },
};
const entry = {
  orchestrator: "apps/orchestrator/src/cli/run.ts",
  evaluator: "apps/evaluator/src/cli/worker.ts",
};

function start(p: Proc) {
  const child = spawn(process.execPath, [path.join(ROOT, entry[p.name])], {
    env: {
      ...process.env,
      ...P.processEnv,
      POLL_MS: "150",
      QUEUE_LOCK_MS: "1500",
      OUTBOX_LEASE_S: "2",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr?.on("data", (d: Buffer) => {
    if (log.length < 200) log.push(`${p.name}: ${d.toString().slice(0, 500)}`);
  });
  p.child = child;
  p.starts++;
}

function kill(p: Proc) {
  p.child?.kill("SIGKILL");
  p.child = null;
}

beforeAll(async () => {
  P = await startPlatform({ workers: "external" });
  const prov = await onboardProvider(P);
  const cust = await setupCustomer(P, prov.svId, { totalCap: "40000000", perJobCap: "2000000" });
  vault = cust.vault;
  w = {
    agentToken: cust.agent.token,
    providerToken: prov.providerToken,
    svId: prov.svId,
    targetId: cust.targetId,
    mandateId: cust.mandateId,
  };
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
  kill(procs.orchestrator);
  kill(procs.evaluator);
  await P?.stop();
});

describe("T-OP01: consumers killed mid-job recover without duplicate settlement", () => {
  it(`settles ${JOBS} jobs exactly once while the orchestrator and evaluator are SIGKILLed repeatedly`, async () => {
    const who = {
      provider: P.s.accounts.providerP.address,
      evaluator: P.s.accounts.evaluator.address,
      platform: P.s.accounts.platform.address,
    };
    const before = {
      provider: await P.balance(who.provider),
      evaluator: await P.balance(who.evaluator),
      platform: await P.balance(who.platform),
    };
    const jobs: Hex[] = [];
    for (let i = 0; i < JOBS; i++) jobs.push((await fundedJob(P, w)).jobId);

    start(procs.orchestrator);
    start(procs.evaluator);
    const evalQueue = new Queue(EVALUATIONS_QUEUE, {
      connection: P.queueCfg.connection,
      ...(P.queueCfg.prefix ? { prefix: P.queueCfg.prefix } : {}),
    });
    let kills = 0;
    let midEvaluation = 0;
    // Bounded chaos: KILLS kills, 1–3 s apart (a process needs about a second to start), then recovery.
    // A kill is aimed at the evaluator whenever it holds an evaluation, so some land mid-job.
    const chaosLoop = (async () => {
      for (let i = 0; i < KILLS; i++) {
        await new Promise((r) => setTimeout(r, 1_000 + Math.floor(Math.random() * 2_000)));
        const busy = (await evalQueue.getJobCounts("active")).active ?? 0;
        const victim = busy > 0 || i % 2 === 1 ? procs.evaluator : procs.orchestrator;
        if (victim === procs.evaluator && busy > 0) midEvaluation++;
        kill(victim);
        kills++;
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 500)));
        start(victim);
      }
    })();

    const done = async (jobId: Hex) => {
      const r = (await P.call("GET", `/v1/jobs/${jobId}/receipt`, { token: w.agentToken })).body;
      return (
        r.final === true &&
        r.claims.length === 3 &&
        r.claims.every((c: { paid: boolean }) => c.paid)
      );
    };
    const deadline = Date.now() + 200_000;
    let finished = 0;
    while (Date.now() < deadline) {
      await P.turn(); // mine + index; everything else happens in the killed-and-restarted processes
      await provider.pollOnce().catch(() => {});
      finished = (await Promise.all(jobs.map(done))).filter(Boolean).length;
      if (finished === JOBS) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await chaosLoop;
    await evalQueue.close();
    console.log(
      `T-OP01: ${kills} SIGKILLs (${midEvaluation} during an evaluation), orchestrator started ${procs.orchestrator.starts}x, evaluator ${procs.evaluator.starts}x; ${finished}/${JOBS} jobs settled`,
    );
    expect(finished, log.join("\n").slice(-3000)).toBe(JOBS);
    expect(kills).toBe(KILLS);
    if (KILLS > 0) expect(midEvaluation).toBeGreaterThan(0);

    // Exactly one settlement and exactly one payout per beneficiary for every job.
    for (const jobId of jobs) {
      const j = await P.s.publicClient.readContract({
        address: P.s.escrow,
        abi: jobEscrowAbi,
        functionName: "getJob",
        args: [jobId],
      });
      expect(Number(j.status)).toBe(3); // COMPLETED
      const ev = await P.s.sql<{ name: string; n: number }[]>`
        SELECT name, count(*)::int AS n FROM chain_events WHERE job_id = ${jobId} AND canonical GROUP BY name`;
      expect(Object.fromEntries(ev.map((e) => [e.name, e.n]))).toEqual({
        JobFunded: 1,
        EvidenceSubmitted: 1,
        JobFinalized: 1,
        ClaimCredited: 3,
        ClaimPaid: 3,
      });
      const signed = await P.s.sql`
        SELECT 1 FROM evaluations e JOIN jobs jb ON jb.id = e.job_row_id
         WHERE jb.job_id = ${jobId} AND e.decision <> 'INCONCLUSIVE'`;
      expect(signed).toHaveLength(1);
      for (const b of Object.values(who)) {
        expect(
          await P.s.publicClient.readContract({
            address: P.s.escrow,
            abi: jobEscrowAbi,
            functionName: "claimable",
            args: [jobId, b],
          }),
        ).toBe(0n);
      }
    }
    // Money: each party received exactly its fees for the batch, the vault refunded nothing, the escrow is empty.
    const [fees] = await P.s.sql<{ worker: string; evaluator: string; platform: string }[]>`
      SELECT sum(q.worker_fee)::text AS worker, sum(q.evaluator_fee)::text AS evaluator, sum(q.platform_fee)::text AS platform
        FROM quotes q JOIN jobs j ON j.quote_id = q.id WHERE j.job_id = ANY(${jobs})`;
    expect((await P.balance(who.provider)) - before.provider).toBe(BigInt(fees?.worker ?? 0));
    expect((await P.balance(who.evaluator)) - before.evaluator).toBe(BigInt(fees?.evaluator ?? 0));
    expect((await P.balance(who.platform)) - before.platform).toBe(BigInt(fees?.platform ?? 0));
    expect(await P.balance(P.s.escrow)).toBe(0n);
    expect(
      await P.s.publicClient.readContract({
        address: P.s.escrow,
        abi: jobEscrowAbi,
        functionName: "totalLiabilities",
      }),
    ).toBe(0n);
    expect(await P.s.sql`SELECT 1 FROM keeper_txs WHERE status = 'REVERTED'`).toHaveLength(0);
    expect(await P.s.sql`SELECT 1 FROM dead_letters`).toHaveLength(0);
    void vault;
  }, 300_000);
});
