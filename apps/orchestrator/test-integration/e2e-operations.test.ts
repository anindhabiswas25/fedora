import { createBuyerClient } from "@fedora/buyer-sdk";
import { canonicalize, newId } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ProfileVersionDocument, ServiceManifestV2 } from "@fedora/schemas";
import { type Address, erc20Abi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COMPUTE_REPLAY_V1,
  outputsOf,
  runComputation,
} from "../../../categories/compute-batch/src/index.ts";
import {
  CONTENT_FILE,
  contentSummaryOf,
  HUMAN_REVIEW_V1,
  LAUNCH_BRIEF,
  LAUNCH_NOTE,
  LAUNCH_RIGHTS,
  RIGHTS_FILE,
} from "../../../categories/content-generate/src/index.ts";
import {
  CUSTOMERS,
  DATA_TRANSFORM_V1,
  runRecipe,
} from "../../../categories/data-transform/src/index.ts";
import { runCheck } from "../../../categories/operations-monitor/src/host.ts";
import {
  checkSetHashOf,
  HEALTH_CHECKS,
  MONITOR_CHECK_V1,
  monitorSummaryOf,
} from "../../../categories/operations-monitor/src/index.ts";
import { createOperationsRunner, type FundingSigner } from "../../../packages/agent/src/index.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import { onboardProvider, type Platform, startPlatform } from "./platform.ts";

/**
 * Step 11 exit gate (docs/PLAN-v2-platform.md; ADR-014), on a private chain:
 *   S-01  duplicate scheduler events and a restart give one run per planned slot; a recurring schedule
 *         produces real jobs, funded once each; an outage is a valid finding; an exhausted budget pauses
 *   W-01  a cycle, or a worst case above the parent budget, is denied before anything is quoted or funded
 *   W-02  a funding attempt whose outcome is uncertain is reconciled, never repeated: one payment
 *   plus  a two-step multi-category workflow (data.transform → compute.batch) passing a typed artifact,
 *         and content.generate settling only on the agreed reviewer's signature
 */
let P: Platform;
let s: Stack;
const PRICE = "200000";
const PER_JOB = "600000";
const reviewer = privateKeyToAccount(generatePrivateKey());

const st = {} as {
  providerToken: string;
  providerId: string;
  ownerToken: string;
  agentToken: string;
  mandateId: Hex;
  vault: Address;
  targetId: string;
  sp: { principalId: string; clientSecret: string };
  sv: Record<"monitor" | "transform" | "compute" | "content", { svId: string; svHash: Hex }>;
};

const balance = (who: Address) =>
  s.publicClient.readContract({
    address: s.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [who],
  });
const chainNow = async () => Number((await s.publicClient.getBlock()).timestamp);
const warp = async (seconds: number) => {
  await P.rpc("evm_increaseTime", [seconds]);
  await P.mine();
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

const enc = (t: string) => new TextEncoder().encode(t);

/** One honest provider for all four profiles. */
/** The reference worker; `wrongCompute` delivers a computation with one sum changed (RESULT_MISMATCH). */
const worker = (o: { wrongCompute?: boolean } = {}) =>
  createProvider({
    apiUrl: P.baseUrl,
    principalId: st.sp.principalId,
    clientSecret: st.sp.clientSecret,
    privateKey: s.accounts.providerP.privateKey,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
    apiVersion: "2.0",
    quotes: {
      serviceVersions: Object.fromEntries(Object.values(st.sv).map((v) => [v.svHash, PRICE])),
    },
    handler: async (job) => {
      const a = job.agreement as any;
      const t0 = new Date().toISOString();
      const done = (
        files: Record<string, { bytes: Uint8Array; mediaType: any }>,
        summary: unknown,
        outputFile: string,
      ) => ({
        files,
        summary: summary as never,
        startedAt: t0,
        endedAt: new Date().toISOString(),
        outputFile,
      });
      switch (a.profile.id) {
        case "monitor-check-v1": {
          const r = await runCheck(
            job.target.baseUrl as string,
            a.input.checkSet,
            await chainNow(),
            true,
          );
          return done(
            {
              "report.json": {
                bytes: enc(canonicalize(r as never)),
                mediaType: "application/json",
              },
            },
            monitorSummaryOf(r),
            "report.json",
          );
        }
        case "data-transform-v1": {
          const r = runRecipe(a.input);
          return done(
            {
              "output.csv": { bytes: enc(r.csv), mediaType: "text/plain" },
              "mapping.json": {
                bytes: enc(canonicalize(r.mapping)),
                mediaType: "application/json",
              },
              "report.json": { bytes: enc(canonicalize(r.report)), mediaType: "application/json" },
            },
            {
              inputRows: r.report.inputRows,
              outputRows: r.report.outputRows,
              duplicates: r.report.duplicates,
              invalid: r.report.invalid,
            },
            "report.json",
          );
        }
        case "compute-replay-v1": {
          const r = runComputation(a.input);
          if (o.wrongCompute) {
            const g = (r.results as any).groups[0];
            const k = Object.keys(g.sums)[0]!;
            g.sums[k] = g.sums[k] === "0.00" ? "1.00" : "0.00"; // always a different value
          }
          return done(
            { "results.json": { bytes: enc(canonicalize(r)), mediaType: "application/json" } },
            { computation: r.computation, inputRows: r.inputRows, outputs: outputsOf(r) },
            "results.json",
          );
        }
        case "human-review-v1":
          return done(
            {
              [CONTENT_FILE]: { bytes: enc(LAUNCH_NOTE), mediaType: "text/plain" },
              [RIGHTS_FILE]: {
                bytes: enc(canonicalize(LAUNCH_RIGHTS as never)),
                mediaType: "application/json",
              },
            },
            contentSummaryOf(LAUNCH_NOTE),
            CONTENT_FILE,
          );
        default:
          throw new Error(`unexpected profile ${a.profile.id}`);
      }
    },
  });

/** The agent wallet; `crashAfterSend` sends and then fails, like a process dying before it reports. */
const signer = (o: { crashAfterSend?: boolean } = {}): FundingSigner => ({
  async fund(tx) {
    const txHash = await s.send("agentA", {
      chainId: tx.chainId,
      to: tx.to,
      data: tx.data,
      value: tx.value,
    } as never);
    if (o.crashAfterSend) throw new Error("process died after sending");
    return { ok: true, txHash, jobId: tx.expect?.jobId as Hex, totalBaseUnits: "0" };
  },
});

const runner = (o: { crashAfterSend?: boolean } = {}) =>
  createOperationsRunner({
    client: createBuyerClient({ apiUrl: P.baseUrl, token: st.agentToken }),
    signer: signer(o),
    policy: {
      chainId: 31337,
      vault: st.vault,
      mandateId: st.mandateId,
      maxPerJobBaseUnits: BigInt(PER_JOB),
    },
  });

const jobStatus = async (jobId: string) =>
  (await s.sql<{ status: string }[]>`SELECT status FROM jobs WHERE job_id = ${jobId}`)[0]?.status;

/** Provider signs and delivers; the platform turns; until every listed job is final. */
async function settleAll(jobIds: string[], w = worker()) {
  await P.pumpUntil(
    async () => {
      await w.signPendingQuotes();
      for (let i = 0; i < jobIds.length; i++) await w.pollOnce();
      const st2 = await Promise.all(jobIds.map(jobStatus));
      return st2.every((x) => x === "COMPLETED" || x === "REJECTED" || x === "EXPIRED");
    },
    "jobs final",
    80,
  );
}

/**
 * The runner funds every listed run exactly once (a second pass funds nothing), the provider delivers,
 * and each job settles ACCEPTED with the expected health.
 */
async function fundAndSettle(count: number, health: string) {
  const w = worker();
  await w.signPendingQuotes();
  const vaultBefore = await balance(st.vault);
  const first = await runner().fundPending();
  expect(
    first.map((a) => a.outcome),
    JSON.stringify(first),
  ).toEqual(Array(count).fill("FUNDED"));
  expect((await runner().fundPending()).filter((a) => a.outcome === "FUNDED")).toEqual([]);
  const jobIds = first.map((a) => a.jobId);
  await settleAll(jobIds, w);
  expect((await runner().fundPending()).filter((a) => a.outcome === "FUNDED")).toEqual([]);
  expect(vaultBefore - (await balance(st.vault))).toBeGreaterThan(0n);
  const outcomes = await s.sql<{ status: string; health: string }[]>`
    SELECT j.status, e.record->'subjectOutcome'->>'health' AS health
      FROM jobs j JOIN evaluations e ON e.job_row_id = j.id AND e.decision = 'ACCEPT'
     WHERE j.job_id = ANY(${jobIds})`;
  expect(outcomes).toHaveLength(count);
  // /api/orders answers 500 on the fixture: a confirmed, valid finding.
  expect(outcomes.every((o) => o.status === "COMPLETED" && o.health === health)).toBe(true);
}

const monitorIntent = () => ({
  type: "fedora.intent",
  schemaVersion: "2.0",
  categoryId: "operations.monitor",
  requiredCapabilities: ["monitor.endpoint-check"],
  input: {
    targetRef: st.targetId,
    checkSet: HEALTH_CHECKS,
    checkSetHash: checkSetHashOf(HEALTH_CHECKS),
    plannedAt: "{{plannedAt}}",
    windowSeconds: 7200,
  },
  dataClass: "public",
  maxTotalBaseUnits: PER_JOB,
  maxDurationSeconds: 900,
  mandateId: st.mandateId,
});

beforeAll(async () => {
  P = await startPlatform();
  s = P.s;
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  st.providerId = (await s.sql<{ id: string }[]>`SELECT id FROM providers LIMIT 1`)[0]!.id;
  st.sv = {
    monitor: await publish(
      "ref-monitor",
      "operations.monitor",
      ["monitor.endpoint-check"],
      MONITOR_CHECK_V1,
      "low",
    ),
    transform: await publish(
      "ref-transform",
      "data.transform",
      ["csv.normalize", "csv.deduplicate"],
      DATA_TRANSFORM_V1,
      "low",
    ),
    compute: await publish(
      "ref-compute",
      "compute.batch",
      ["compute.aggregate"],
      COMPUTE_REPLAY_V1,
      "low",
    ),
    content: await publish(
      "ref-content",
      "content.generate",
      ["content.copy"],
      HUMAN_REVIEW_V1,
      "supervised",
    ),
  };
  await P.signIn(reviewer);
  st.ownerToken = await P.signIn(s.accounts.ownerA);
  await P.call("POST", "/v1/organizations", {
    token: st.ownerToken,
    body: { name: "Customer", kind: "customer" },
  });
  const tgt = await P.call("POST", "/v2/targets", {
    token: st.ownerToken,
    body: {
      name: "staging fixture",
      baseUrl: P.fixture.baseUrl,
      revision: P.fixture.revision,
      dataClass: "public",
      suites: [
        {
          suiteId: HEALTH_CHECKS.id,
          suiteHash: checkSetHashOf(HEALTH_CHECKS),
          profile: "monitor-check-v1",
        },
      ],
    },
  });
  expect(tgt.status, JSON.stringify(tgt.body)).toBe(201);
  st.targetId = tgt.body.id;
  const prep = await P.call("POST", "/v1/mandates/prepare", {
    token: st.ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: Math.floor(Date.now() / 1000) + 30 * 86_400,
      maxJobDuration: 900,
      totalCap: "50000000",
      dailyCap: "50000000",
      perJobCap: PER_JOB,
      depositBaseUnits: "50000000",
      allowedServiceVersionIds: Object.values(st.sv).map((v) => v.svId),
      reviewers: [reviewer.address],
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

const tick = (id: string) =>
  P.call("POST", `/v2/schedules/${id}/tick`, { token: st.agentToken, body: {} });

describe("S-01: one run per planned slot, through duplicate events and a restart", () => {
  let scheduleId: string;

  it("concurrent duplicate ticks record each due slot once and quote it once", async () => {
    const now = await chainNow();
    const r = await P.call("POST", "/v2/schedules", {
      token: st.agentToken,
      body: {
        name: "health every 10 min",
        intent: monitorIntent(),
        cadence: { kind: "interval", everySeconds: 600 },
        startAt: now - 1500,
        maxRuns: 20,
        maxTotalBaseUnits: (BigInt(PER_JOB) * 5n).toString(),
        missedRunPolicy: "run-all",
      },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    scheduleId = r.body.scheduleId;
    const results = await Promise.all([tick(scheduleId), tick(scheduleId), tick(scheduleId)]);
    for (const x of results) expect(x.status, JSON.stringify(x.body)).toBe(200);
    const runs = await s.sql<{ planned_at: string; quote_id: string | null }[]>`
      SELECT planned_at::text, quote_id FROM schedule_runs WHERE schedule_id = ${scheduleId} ORDER BY planned_at`;
    expect(runs.map((x) => Number(x.planned_at))).toEqual([now - 1500, now - 900, now - 300]);
    expect(runs.every((x) => x.quote_id)).toBe(true);
    const [{ n }] =
      (await s.sql`SELECT count(*)::int AS n FROM quotes q JOIN schedule_runs r ON r.quote_id = q.id
                                  WHERE r.schedule_id = ${scheduleId}`) as unknown as [
        { n: number },
      ];
    expect(n).toBe(3);
    // A later duplicate finds nothing new.
    const again = await tick(scheduleId);
    expect(again.body.newSlots).toEqual([]);
    expect(again.body.runs).toHaveLength(3);
    await fundAndSettle(3, "DEGRADED");
  });

  it("a crash between recording a slot and quoting it is completed once after restart", async () => {
    await warp(600);
    const [{ p }] = (await s.sql`SELECT max(planned_at)::text AS p FROM schedule_runs
                                 WHERE schedule_id = ${scheduleId}`) as unknown as [{ p: string }];
    const slot = Number(p) + 600;
    // What a crashed scheduler leaves behind: the slot recorded and reserved, no quote.
    await s.sql.begin(async (tx) => {
      await tx`INSERT INTO schedule_runs (id, schedule_id, planned_at, status, reserved)
               VALUES (${newId("srun")}, ${scheduleId}, ${slot}, 'PLANNED', ${PER_JOB})`;
      await tx`UPDATE schedules SET reserved = reserved + ${PER_JOB}, runs_created = runs_created + 1
                WHERE id = ${scheduleId}`;
    });
    await Promise.all([tick(scheduleId), tick(scheduleId)]);
    const rows = await s.sql<{ quote_id: string | null }[]>`
      SELECT quote_id FROM schedule_runs WHERE schedule_id = ${scheduleId} AND planned_at = ${slot}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.quote_id).toMatch(/^quote_/);
    const [{ n }] = (await s.sql`SELECT count(*)::int AS n FROM schedule_runs
                                 WHERE schedule_id = ${scheduleId}`) as unknown as [{ n: number }];
    expect(n).toBe(4);
  });

  it("the recovered run is funded once and settles like the others", async () => {
    await fundAndSettle(1, "DEGRADED");
  });

  it("an outage the evaluator also sees is accepted as a finding (DOWN), not as a failed check", async () => {
    await warp(600);
    const t = await tick(scheduleId);
    expect(t.body.newSlots).toHaveLength(1);
    const w = worker();
    await w.signPendingQuotes();
    const [a] = await runner().fundPending();
    expect(a?.outcome).toBe("FUNDED");
    P.fixture.setDown(true);
    try {
      await settleAll([a!.jobId], w);
    } finally {
      P.fixture.setDown(false);
    }
    const [e] = await s.sql<{ decision: string; health: string }[]>`
      SELECT e.decision, e.record->'subjectOutcome'->>'health' AS health
        FROM evaluations e JOIN jobs j ON j.id = e.job_row_id WHERE j.job_id = ${a!.jobId}`;
    expect(e).toEqual({ decision: "ACCEPT", health: "DOWN" });
  });

  it("an exhausted budget pauses the schedule with a reason; the slot is recorded, not paid", async () => {
    await warp(600);
    const t = await tick(scheduleId);
    expect(t.body.status).toBe("PAUSED");
    expect(t.body.statusReason).toBe("BUDGET_EXHAUSTED");
    expect(t.body.runs.at(-1)).toMatchObject({ status: "SKIPPED", reason: "BUDGET_EXHAUSTED" });
    expect(t.body.runs.filter((r: { status: string }) => r.status === "QUOTED")).toHaveLength(5);
  });
});

describe("a paused or cancelled schedule funds nothing more (security review)", () => {
  it("its quoted runs leave the funding list, and a tick quotes nothing", async () => {
    const now = await chainNow();
    const r = await P.call("POST", "/v2/schedules", {
      token: st.agentToken,
      body: {
        name: "to cancel",
        intent: monitorIntent(),
        cadence: { kind: "interval", everySeconds: 600 },
        startAt: now - 10,
        maxRuns: 5,
        maxTotalBaseUnits: (BigInt(PER_JOB) * 5n).toString(),
        missedRunPolicy: "run-all",
      },
    });
    const id = r.body.scheduleId as string;
    const t1 = await tick(id);
    expect(t1.body.runs).toHaveLength(1);
    await worker().signPendingQuotes();
    const listed = async () =>
      (await P.call("GET", "/v2/funding-requests", { token: st.agentToken })).body.data.filter(
        (x: { quoteId: string }) => x.quoteId === t1.body.runs[0].quoteId,
      );
    expect(await listed()).toHaveLength(1);
    await P.call("POST", `/v2/schedules/${id}/pause`, { token: st.agentToken, body: {} });
    expect(await listed()).toHaveLength(0);
    await P.call("POST", `/v2/schedules/${id}/cancel`, { token: st.agentToken, body: {} });
    await warp(600);
    const t2 = await tick(id);
    expect(t2.body.status).toBe("CANCELLED");
    expect(t2.body.runs).toHaveLength(1);
    expect(
      (await runner().fundPending()).filter((a) => a.quoteId === t1.body.runs[0].quoteId),
    ).toEqual([]);
  });
});

const step = (o: Record<string, unknown>) => ({
  maxTotalBaseUnits: PER_JOB,
  maxDurationSeconds: 900,
  dependsOn: [],
  failurePolicy: "stop",
  ...o,
});
const transformThenCompute = (name: string) => ({
  type: "fedora.workflow",
  schemaVersion: "1.0",
  name,
  maxDepth: 3,
  steps: [
    step({
      id: "normalize",
      categoryId: "data.transform",
      capability: "csv.normalize",
      input: CUSTOMERS,
    }),
    step({
      id: "totals",
      categoryId: "compute.batch",
      capability: "compute.aggregate",
      input: {
        computation: "group-sum-v1",
        scale: 2,
        dataset: { rows: [] },
        params: { groupBy: "country", sum: ["balance"] },
      },
      bindings: [
        { path: "dataset.rows", fromStep: "normalize", file: "output.csv", as: "csv-rows" },
      ],
      dependsOn: ["normalize"],
    }),
  ],
});

describe("W-01: invalid graphs and budgets are denied before anything is quoted or funded", () => {
  it("a cycle is refused at definition time", async () => {
    const quotesBefore = (await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!
      .n;
    const d = transformThenCompute("cyclic");
    (d.steps[0] as any).dependsOn = ["totals"];
    const r = await P.call("POST", "/v2/workflows", { token: st.agentToken, body: d });
    expect(r.status).toBe(400);
    expect(r.body.details.issues).toContain("cycle through normalize, totals");
    expect((await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!.n).toBe(
      quotesBefore,
    );
  });

  it("a run whose worst case exceeds the parent budget is refused; nothing is quoted", async () => {
    const def = await P.call("POST", "/v2/workflows", {
      token: st.agentToken,
      body: transformThenCompute("over budget"),
    });
    expect(def.status, JSON.stringify(def.body)).toBe(201);
    const r = await P.call("POST", `/v2/workflows/${def.body.workflowId}/runs`, {
      token: st.agentToken,
      body: { mandateId: st.mandateId, budgetBaseUnits: (BigInt(PER_JOB) * 2n - 1n).toString() },
    });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("BUDGET_EXCEEDED");
    const [{ n }] = (await s.sql`SELECT count(*)::int AS n FROM workflow_runs
                                 WHERE workflow_id = ${def.body.workflowId}`) as unknown as [
      { n: number },
    ];
    expect(n).toBe(0);
  });
});

describe("workflow: data.transform → compute.batch with a typed artifact, one parent budget", () => {
  it("runs both steps in order and binds the normalized CSV into the computation", async () => {
    const def = await P.call("POST", "/v2/workflows", {
      token: st.agentToken,
      body: transformThenCompute("customers by country"),
    });
    const run = await P.call("POST", `/v2/workflows/${def.body.workflowId}/runs`, {
      token: st.agentToken,
      body: { mandateId: st.mandateId, budgetBaseUnits: (BigInt(PER_JOB) * 2n).toString() },
    });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const runId = run.body.runId as string;
    const r = runner();
    const w = worker();
    for (const stepId of ["normalize", "totals"]) {
      const v = (await r.advanceWorkflow(runId)) as any;
      const s1 = v.steps.find((x: { stepId: string }) => x.stepId === stepId);
      expect(s1.status, JSON.stringify(v)).toBe("QUOTED");
      await w.signPendingQuotes();
      const funded = await r.fundPending();
      expect(funded.map((a) => a.outcome)).toEqual(["FUNDED"]);
      await settleAll([funded[0]!.jobId], w);
    }
    const done = (await r.advanceWorkflow(runId)) as any;
    expect(done.status, JSON.stringify(done)).toBe("SUCCEEDED");
    expect(done.reserved).toBe(done.budget);
    const totalsJob = done.steps.find((x: { stepId: string }) => x.stepId === "totals").jobId;
    const [ev] = await s.sql<{ outcome: any }[]>`
      SELECT e.record->'subjectOutcome' AS outcome FROM evaluations e JOIN jobs j ON j.id = e.job_row_id
       WHERE j.job_id = ${totalsJob}`;
    expect(ev!.outcome).toMatchObject({ computation: "group-sum-v1", inputRows: 4 });
  });
});

describe("W-02: an uncertain funding attempt is reconciled, never repeated", () => {
  it("a crash after sending leaves one funded job and one payment; a blind resend reverts", async () => {
    const def = await P.call("POST", "/v2/workflows", {
      token: st.agentToken,
      body: { ...transformThenCompute("single"), steps: [transformThenCompute("x").steps[0]] },
    });
    const run = await P.call("POST", `/v2/workflows/${def.body.workflowId}/runs`, {
      token: st.agentToken,
      body: { mandateId: st.mandateId, budgetBaseUnits: PER_JOB },
    });
    const runId = run.body.runId as string;
    await runner().advanceWorkflow(runId);
    const w = worker();
    await w.signPendingQuotes();
    const vaultBefore = await balance(st.vault);
    const crashed = await runner({ crashAfterSend: true }).fundPending();
    expect(crashed.map((a) => a.outcome)).toEqual(["UNCERTAIN"]);
    const jobId = crashed[0]!.jobId;
    const charged = vaultBefore - (await balance(st.vault));
    expect(charged).toBeGreaterThan(0n);
    // The platform catches up from the chain; the runner then sees the job and does nothing.
    await P.pumpUntil(async () => (await jobStatus(jobId)) !== undefined, "job indexed");
    const retry = await runner().fundPending();
    expect(retry.filter((a) => a.jobId === jobId)).toEqual([]);
    expect(vaultBefore - (await balance(st.vault))).toBe(charged);
    // Even a blind resend of the same funding call is refused by the escrow (JobExists).
    const q = (
      await s.sql<
        { quote_id: string }[]
      >`SELECT quote_id FROM workflow_steps WHERE run_id = ${runId}`
    )[0]!;
    const prep = await P.call("POST", "/v2/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: q.quote_id, mandateId: st.mandateId },
    });
    if (prep.status === 200)
      await expect(s.send("agentA", prep.body.transaction)).rejects.toThrow();
    expect(vaultBefore - (await balance(st.vault))).toBe(charged);
    await settleAll([jobId], w);
    expect((await runner().advanceWorkflow(runId)) as any).toMatchObject({ status: "SUCCEEDED" });
  });
});

describe("content.generate: quality settles only on the agreed reviewer's signature", () => {
  const intent = (review: boolean) => ({
    type: "fedora.intent",
    schemaVersion: "2.0",
    categoryId: "content.generate",
    requiredCapabilities: ["content.copy"],
    input: LAUNCH_BRIEF,
    dataClass: "public",
    maxTotalBaseUnits: PER_JOB,
    maxDurationSeconds: 900,
    mandateId: st.mandateId,
    ...(review
      ? { review: { reviewer: reviewer.address, rubric: "Accurate, clear and on brief." } }
      : {}),
  });

  it("is never quoted without a reviewer, and settles on the reviewer's signed ACCEPT", async () => {
    const no = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: intent(false) });
    // Every content service is excluded for the missing reviewer: no quote exists.
    expect(no.status).toBe(422);
    expect(JSON.stringify(no.body.details)).toContain("REVIEW_REQUIRED");
    const q = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: intent(true) });
    expect(q.status, JSON.stringify(q.body)).toBe(202);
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
      const [r] =
        await s.sql`SELECT 1 FROM reviews r JOIN jobs j ON j.id = r.job_row_id WHERE j.job_id = ${q.body.jobId}`;
      return r !== undefined;
    }, "review opened");
    const reviewerToken = await P.signIn(reviewer);
    const list = await P.call("GET", "/v2/reviews?status=OPEN", { token: reviewerToken });
    const rv = list.body.reviews.find((x: { jobId: string }) => x.jobId === q.body.jobId);
    expect(rv.proposal).toEqual({ decision: "ACCEPT", reasonCode: "DELIVERED" });
    const draft = await P.call("POST", `/v2/reviews/${rv.reviewId}/draft`, {
      token: reviewerToken,
      body: { decision: "ACCEPT", note: "Accurate and on brief." },
    });
    const td = draft.body.typedData;
    const signature = await reviewer.signTypedData({
      ...td,
      message: { ...td.message, validUntil: BigInt(td.message.validUntil) },
    });
    const ok = await P.call("POST", `/v2/reviews/${rv.reviewId}/decision`, {
      token: reviewerToken,
      body: { record: draft.body.record, signature },
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    await P.pumpUntil(async () => (await jobStatus(q.body.jobId)) === "COMPLETED", "settled");
    const rc = (await P.call("GET", `/v2/jobs/${q.body.jobId}/receipt`, { token: st.agentToken }))
      .body;
    expect(rc.outcome).toMatchObject({
      settlementPath: "ACCEPTED",
      review: { decision: "ACCEPT", reviewer: reviewer.address.toLowerCase() },
    });
    expect(rc.outcome.subjectOutcome).toMatchObject({ license: "non-exclusive-commercial" });
  });
});

/**
 * PRD v2 §23 "one workflow step fails after earlier paid work": completed obligations are kept, the next
 * steps stop, and only the eligible amounts are refunded (plan Step 16, security matrix row §23-19).
 */
describe("a workflow step that fails after an earlier paid step", () => {
  it("keeps the paid step settled, stops the run, and refunds only what the failed step's terms allow", async () => {
    const def = await P.call("POST", "/v2/workflows", {
      token: st.agentToken,
      body: transformThenCompute("paid then failed"),
    });
    expect(def.status, JSON.stringify(def.body)).toBe(201);
    const run = await P.call("POST", `/v2/workflows/${def.body.workflowId}/runs`, {
      token: st.agentToken,
      body: { mandateId: st.mandateId, budgetBaseUnits: (BigInt(PER_JOB) * 2n).toString() },
    });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const runId = run.body.runId as string;
    const r = runner();
    const provider = s.accounts.providerP.address;

    // Step 1 (data.transform) is delivered honestly and paid.
    await r.advanceWorkflow(runId);
    const honest = worker();
    await honest.signPendingQuotes();
    const first = await r.fundPending();
    expect(first.map((a) => a.outcome)).toEqual(["FUNDED"]);
    await settleAll([first[0]!.jobId], honest);
    expect(await jobStatus(first[0]!.jobId)).toBe("COMPLETED");

    // Step 2 (compute.batch) is quoted from step 1's output, funded, and delivered wrong.
    const quoted = (await r.advanceWorkflow(runId)) as any;
    expect(quoted.steps.find((x: any) => x.stepId === "totals").status).toBe("QUOTED");
    const wrong = worker({ wrongCompute: true });
    await wrong.signPendingQuotes();
    const vaultBefore = await balance(st.vault);
    const providerBefore = await balance(provider);
    const second = await r.fundPending();
    expect(second.map((a) => a.outcome)).toEqual(["FUNDED"]);
    const failedJob = second[0]!.jobId;
    await settleAll([failedJob], wrong);
    expect(await jobStatus(failedJob)).toBe("REJECTED");
    await P.pumpUntil(
      async () =>
        (
          await s.sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
             WHERE j.job_id = ${failedJob} AND c.paid = c.credited`
        )[0]!.n === 2,
      "evaluator fee and refund paid",
    );

    // The run stops with the reason; the paid step stays settled.
    const done = (await r.advanceWorkflow(runId)) as any;
    expect(done.status, JSON.stringify(done)).toBe("FAILED");
    expect(done.steps.find((x: any) => x.stepId === "normalize")).toMatchObject({
      status: "SUCCEEDED",
    });
    expect(done.steps.find((x: any) => x.stepId === "totals")).toMatchObject({
      status: "FAILED",
    });
    const [paid] = await s.sql<{ unpaid: number; claims: number }[]>`
      SELECT count(*) FILTER (WHERE c.paid <> c.credited)::int AS unpaid, count(*)::int AS claims
        FROM claims c JOIN jobs j ON j.id = c.job_row_id WHERE j.job_id = ${first[0]!.jobId}`;
    expect(paid).toEqual({ unpaid: 0, claims: 3 }); // worker, evaluator and platform, all paid

    // Only the failed step's eligible amount came back: the vault paid exactly its evaluator fee, and
    // the provider got nothing for it.
    const [price] = await s.sql<{ evaluator: string }[]>`
      SELECT q.agreement->'price'->>'evaluator' AS evaluator FROM jobs j JOIN quotes q ON q.id = j.quote_id
       WHERE j.job_id = ${failedJob}`;
    expect(vaultBefore - (await balance(st.vault))).toBe(BigInt(price!.evaluator));
    expect(await balance(provider)).toBe(providerBefore);

    // Nothing else is quoted or funded for this run.
    expect(await r.fundPending()).toEqual([]);
  });
});

describe("list endpoints: complete, newest first, paged, filtered and tenant-scoped", () => {
  /** Walks every page of a list with a small page size and returns the ids in order. */
  async function all(token: string, path: string, idOf: (x: any) => string): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const sep = path.includes("?") ? "&" : "?";
      const r = await P.call("GET", `${path}${sep}limit=2${cursor ? `&cursor=${cursor}` : ""}`, {
        token,
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      ids.push(...r.body.data.map(idOf));
      cursor = r.body.nextCursor;
    } while (cursor);
    return ids;
  }
  const orgOf = async () =>
    (await s.sql<{ org_id: string }[]>`SELECT org_id FROM mandates LIMIT 1`)[0]!.org_id;

  it("quotes, schedules, workflows and runs match the database exactly, across pages", async () => {
    const org = await orgOf();
    const expectIds = async (
      table: "quotes" | "schedules" | "workflows" | "workflow_runs",
      got: string[],
    ) => {
      const rows =
        table === "quotes"
          ? await s.sql<
              { id: string }[]
            >`SELECT id FROM quotes WHERE org_id = ${org} AND schema_version = '2.0' ORDER BY id DESC`
          : await s.sql<
              { id: string }[]
            >`SELECT id FROM ${s.sql(table)} WHERE org_id = ${org} ORDER BY id DESC`;
      expect(rows.length).toBeGreaterThan(1);
      expect(got).toEqual(rows.map((r) => r.id));
    };
    await expectIds("quotes", await all(st.ownerToken, "/v2/quotes", (x) => x.quoteId));
    await expectIds("schedules", await all(st.ownerToken, "/v2/schedules", (x) => x.scheduleId));
    await expectIds("workflows", await all(st.ownerToken, "/v2/workflows", (x) => x.workflowId));
    await expectIds("workflow_runs", await all(st.ownerToken, "/v2/workflow-runs", (x) => x.runId));
    // Service principals see the same lists for their own organization.
    expect(await all(st.agentToken, "/v2/quotes", (x) => x.quoteId)).toEqual(
      await all(st.ownerToken, "/v2/quotes", (x) => x.quoteId),
    );
  });

  it("filters agree with the detail views", async () => {
    const cancelled = await P.call("GET", "/v2/schedules?status=CANCELLED", {
      token: st.ownerToken,
    });
    expect(cancelled.body.data.length).toBeGreaterThan(0);
    for (const sc of cancelled.body.data) {
      const one = await P.call("GET", `/v2/schedules/${sc.scheduleId}`, { token: st.ownerToken });
      expect(one.body.status).toBe("CANCELLED");
      expect(one.body.reserved).toBe(sc.reserved);
    }
    const failed = await P.call("GET", "/v2/workflow-runs?status=FAILED", { token: st.ownerToken });
    expect(failed.body.data.length).toBeGreaterThan(0);
    for (const r of failed.body.data) {
      const one = await P.call("GET", `/v2/workflow-runs/${r.runId}`, { token: st.ownerToken });
      expect(one.body).toMatchObject({ status: "FAILED", budget: r.budget, reserved: r.reserved });
    }
    for (const status of ["SIGNED", "DECLINED", "EXPIRED", "PENDING_SIGNATURE"]) {
      const q = await P.call("GET", `/v2/quotes?status=${status}&limit=100`, {
        token: st.ownerToken,
      });
      expect(q.status).toBe(200);
      for (const x of q.body.data) {
        const one = await P.call("GET", `/v2/quotes/${x.quoteId}`, { token: st.ownerToken });
        expect(one.body.status).toBe(status);
      }
    }
    const byCategory = await P.call("GET", "/v2/quotes?categoryId=compute.batch&limit=100", {
      token: st.ownerToken,
    });
    expect(byCategory.body.data.length).toBeGreaterThan(0);
    expect(byCategory.body.data.every((x: any) => x.categoryId === "compute.batch")).toBe(true);
  });

  it("mandates and service principals are listed without secrets", async () => {
    const m = await P.call("GET", "/v1/mandates", { token: st.ownerToken });
    expect(m.status).toBe(200);
    expect(m.body.data.map((x: any) => x.mandateId)).toContain(st.mandateId);
    expect(
      (await P.call("GET", "/v1/mandates?status=REVOKED", { token: st.ownerToken })).body.data,
    ).toEqual([]);
    const p = await P.call("GET", "/v1/principals", { token: st.ownerToken });
    expect(p.status).toBe(200);
    expect(p.body.data.length).toBeGreaterThan(0);
    const text = JSON.stringify(p.body);
    expect(text).not.toMatch(/secret|fk_|ft_/i);
    // A service principal without principals:write cannot list its organization's principals.
    expect((await P.call("GET", "/v1/principals", { token: st.agentToken })).status).toBe(403);
  });

  it("another organization sees none of it, and a provider cannot read buyer lists", async () => {
    const stranger = privateKeyToAccount(generatePrivateKey());
    const tok = await P.signIn(stranger);
    const org = await P.call("POST", "/v1/organizations", {
      token: tok,
      body: { name: "stranger", kind: "customer" },
    });
    expect(org.status).toBe(201);
    for (const path of [
      "/v2/quotes",
      "/v2/schedules",
      "/v2/workflows",
      "/v2/workflow-runs",
      "/v1/mandates",
      "/v1/principals",
    ]) {
      const r = await P.call("GET", path, { token: tok });
      expect(r.status, path).toBe(200);
      expect(r.body.data, path).toEqual([]);
    }
    for (const path of ["/v2/quotes", "/v2/schedules", "/v2/workflow-runs", "/v1/mandates"]) {
      expect((await P.call("GET", path, { token: st.providerToken })).status, path).toBe(403);
    }
    expect((await P.call("GET", "/v2/quotes?cursor=%25%25%25", { token: tok })).status).toBe(200);
  });
});

describe("sign-out revokes the session on the server", () => {
  it("logout ends this token only; allSessions ends every wallet session", async () => {
    const who = privateKeyToAccount(generatePrivateKey());
    const a = await P.signIn(who);
    const b = await P.signIn(who);
    const out = await P.call("POST", "/v1/auth/logout", { token: a });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.revoked).toBe(1);
    expect((await P.call("GET", "/v1/me", { token: a })).status).toBe(401);
    expect((await P.call("GET", "/v1/me", { token: b })).status).toBe(200);

    const c = await P.signIn(who);
    const all = await P.call("POST", "/v1/auth/logout?allSessions=true", { token: b });
    expect(all.body.revoked).toBe(2);
    expect((await P.call("GET", "/v1/me", { token: b })).status).toBe(401);
    expect((await P.call("GET", "/v1/me", { token: c })).status).toBe(401);
    // A revoked token can't sign out again, and signing in again still works.
    expect((await P.call("POST", "/v1/auth/logout", { token: a })).status).toBe(401);
    expect((await P.call("GET", "/v1/me", { token: await P.signIn(who) })).status).toBe(200);
  });

  it("a service principal can drop its own token but not use allSessions", async () => {
    const sp = await P.servicePrincipal(st.ownerToken, ["jobs:read"]);
    const bad = await P.call("POST", "/v1/auth/logout?allSessions=true", { token: sp.token });
    expect(bad.status).toBe(400);
    expect((await P.call("POST", "/v1/auth/logout", { token: sp.token })).body.revoked).toBe(1);
    expect((await P.call("GET", "/v2/jobs", { token: sp.token })).status).toBe(401);
  });
});

describe("GET /v2/provider/services: a provider's own services with every version", () => {
  it("matches the database, says why a version is not hireable, and is provider-only", async () => {
    const r = await P.call("GET", "/v2/provider/services?limit=100", { token: st.providerToken });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [prov] = await s.sql<
      { org_id: string }[]
    >`SELECT org_id FROM providers WHERE id = ${st.providerId}`;
    const services = await s.sql<{ id: string }[]>`
      SELECT id FROM services WHERE org_id = ${prov!.org_id} ORDER BY id DESC`;
    expect(r.body.data.map((x: any) => x.serviceId)).toEqual(services.map((x) => x.id));
    const versions = await s.sql<{ id: string; status: string }[]>`
      SELECT id, status FROM service_versions WHERE org_id = ${prov!.org_id}`;
    const listed = r.body.data.flatMap((x: any) => x.versions);
    expect(listed.map((v: any) => v.serviceVersionId).sort()).toEqual(
      versions.map((v) => v.id).sort(),
    );
    for (const v of listed) {
      expect(v.status).toBe(versions.find((x) => x.id === v.serviceVersionId)!.status);
      if (!v.hireable) expect(typeof v.notHireableReason).toBe("string");
    }
    expect(listed.some((v: any) => v.hireable)).toBe(true);
    expect((await P.call("GET", "/v2/provider/services", { token: st.ownerToken })).status).toBe(
      403,
    );
  });
});
