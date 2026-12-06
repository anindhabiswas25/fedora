import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { Intent, ProfileVersionDocument, ServiceManifestV2 } from "@fedora/schemas";
import type { Address, Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentAccess } from "../../../categories/ai-assessment/src/host.ts";
import {
  AGENT_BENCHMARK_V1,
  assessmentDoc,
  DATASET,
  DATASET_HASH,
  HIDDEN_HASH as HIDDEN_TASKS_HASH,
  HIDDEN_JSON as HIDDEN_TASKS_JSON,
  type Persona,
  respond,
  startCandidate,
  TASKS,
} from "../../../categories/ai-assessment/src/index.ts";
import { confinedBrowser } from "../../../categories/software-browser/src/host.ts";
import {
  BROWSER_REPLAY_V1,
  browserSummary,
  CHECKOUT,
  OBSERVED,
  resultsDoc,
  scenarioHash,
  startStagingShop,
} from "../../../categories/software-browser/src/index.ts";
import {
  BASE_HASH,
  CODE_TEST_V1,
  GOOD_FIX,
  HIDDEN_HASH,
  HIDDEN_JSON,
  PARTIAL_FIX,
  REPO_FILES,
} from "../../../categories/software-code/src/index.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import { detectRuntime } from "../../../packages/sandbox/src/index.ts";
import { bootstrapPlatform } from "../../api/src/cli/bootstrap.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import { onboardProvider, type Platform, setupCustomer, startPlatform } from "./platform.ts";

/**
 * Step 8 exit gate (docs/PLAN-v2-platform.md), on a private chain, through the unchanged money layer:
 *   software.code   honest repair accepted; partial repair failing a hidden agreed case rejected (Q-03)
 *   software.browser  a truthful defect report accepted (Q-02); a fabricated pass rejected (Q-01)
 *   ai.assessment   an honest assessment of a failing candidate accepted (Q-02); fabricated trials rejected (Q-01)
 * plus sealed evaluation inputs (ADR-011): hidden cases reach the evaluator, never the provider.
 */
let P: Platform;
let s: Stack;
let shop: Awaited<ReturnType<typeof startStagingShop>>;
let candidate: Awaited<ReturnType<typeof startCandidate>>;
const PRICE = "500000";

const st = {} as {
  providerToken: string;
  providerId: string;
  ownerToken: string;
  agentToken: string;
  mandateId: Hex;
  vault: Address;
  sp: { principalId: string; clientSecret: string };
  sv: Record<"code" | "browser" | "agent", { svId: string; svHash: Hex }>;
  shopTarget: string;
  agentTarget: string;
};

async function publish(
  slug: string,
  categoryId: string,
  caps: string[],
  d: ProfileVersionDocument,
  cases: number,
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
    riskTier: "low",
    pricing: { mode: "fixed_job", token: s.token, baseUnits: PRICE },
    limits: { maxRuntimeSeconds: 120, maxConcurrency: 4 },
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
  expect(q.status, JSON.stringify(q.body)).toBe(202);
  const rec = await P.call("POST", `/v2/qualifications/${q.body.id}/result`, {
    token: P.platformToken,
    body: {
      status: "QUALIFIED",
      profile,
      goldSetHash: d.qualification.goldSetHash,
      report: { cases, repeats: 2, trials: cases * 2, validDeliveries: cases * 2 },
    },
  });
  expect(rec.status, JSON.stringify(rec.body)).toBe(200);
  const pub = await P.call("POST", `/v2/service-versions/${v.body.id}/publish`, {
    token: st.providerToken,
  });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
  return {
    svId: v.body.id as string,
    svHash: v.body.serviceVersionHash as Hex,
    hireable: pub.body.hireable as boolean,
    reason: pub.body.notHireableReason,
  };
}

const intent = (
  categoryId: string,
  cap: string,
  profileId: string,
  svId: string,
  input: unknown,
): Intent => ({
  type: "fedora.intent",
  schemaVersion: "2.0",
  categoryId,
  requiredCapabilities: [cap],
  requiredProfileId: profileId,
  serviceVersionId: svId,
  input: input as Intent["input"],
  acceptance: {},
  dataClass: "public",
  maxTotalBaseUnits: "900000",
  maxDurationSeconds: 900,
  mandateId: st.mandateId,
});

type Handler = Parameters<typeof createProvider>[0] extends infer O
  ? O extends { apiVersion: "2.0"; handler: infer H }
    ? H
    : never
  : never;
const provider = (handler: Handler) =>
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
    handler,
  });

const json = (name: string, doc: unknown) => ({
  [name]: {
    bytes: new TextEncoder().encode(canonicalize(doc)),
    mediaType: "application/json" as const,
  },
});
const now = () => new Date().toISOString();

/** Quote, sign, fund, dispatch, deliver through `worker`, settle; returns the receipt. */
async function job(i: Intent, worker: ReturnType<typeof provider>, claims: number) {
  const q = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: i });
  expect(q.status, JSON.stringify(q.body)).toBe(202);
  expect((await worker.signPendingQuotes()).signed).toEqual([q.body.quoteId]);
  const prep = await P.call("POST", "/v2/jobs/prepare", {
    token: st.agentToken,
    body: { quoteId: q.body.quoteId, mandateId: st.mandateId },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(200);
  const txHash = await s.send("agentA", prep.body.transaction);
  const jobId = q.body.jobId as Hex;
  await P.call("POST", `/v2/jobs/${jobId}/fund`, { token: st.agentToken, body: { txHash } });
  await P.pumpUntil(
    async () =>
      (await P.call("GET", `/v2/jobs/${jobId}`, { token: st.agentToken })).body?.dispatch ===
      "DISPATCHED",
    "dispatch",
  );
  const out = await worker.pollOnce();
  expect(out, JSON.stringify(out)).toMatchObject({ kind: "submitted", jobId });
  await P.pumpUntil(async () => {
    const r = await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
       WHERE j.job_id = ${jobId} AND c.paid = c.credited AND c.credited > 0`;
    return (r[0]?.n ?? 0) === claims;
  }, `${claims} paid claims`);
  return (await P.call("GET", `/v2/jobs/${jobId}/receipt`, { token: st.agentToken })).body;
}

beforeAll(async () => {
  P = await startPlatform();
  s = P.s;
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  st.providerId = (await s.sql<{ id: string }[]>`SELECT id FROM providers LIMIT 1`)[0]!.id;
  st.sv = {} as typeof st.sv;
  const code = await publish(
    "ref-code",
    "software.code",
    ["code.repair", "code.inspect"],
    CODE_TEST_V1,
    15,
  );
  // ADR-011: software.code is seeded `implemented` and is NOT hireable until a security review.
  expect(code).toMatchObject({ hireable: false });
  // This local test database only: an operator marks it tested_local with evidence, to exercise the loop.
  const op = await bootstrapPlatform(s.sql, "catalog-operator", ["catalog:write", "audit:read"]);
  const opToken = (
    await P.call("POST", "/v1/auth/token", {
      body: { principalId: op.principalId, clientSecret: op.clientSecret },
    })
  ).body.token;
  const evidence =
    "LOCAL TEST DATABASE ONLY: code-test-v1 on the runc sandbox (ADR-011); never production";
  for (const url of [
    "/v2/profiles/code-test-v1/versions/1.0.0/status",
    "/v2/categories/software.code/status",
  ]) {
    const r = await P.call("POST", url, {
      token: opToken,
      body: { status: "tested_local", evidence },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  st.sv.code = code;
  st.sv.browser = await publish(
    "ref-browser",
    "software.browser",
    ["browser.journey"],
    BROWSER_REPLAY_V1,
    14,
  );
  st.sv.agent = await publish(
    "ref-assessor",
    "ai.assessment",
    ["agent.injection-resilience"],
    AGENT_BENCHMARK_V1,
    15,
  );
  expect(st.sv.browser).toMatchObject({ hireable: true });

  const cust = await setupCustomer(P, st.sv.browser.svId, {
    totalCap: "20000000",
    perJobCap: "900000",
  });
  st.ownerToken = cust.ownerToken;
  st.agentToken = cust.agent.token;
  st.vault = cust.vault;
  const prep = await P.call("POST", "/v1/mandates/prepare", {
    token: cust.ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: Math.floor(Date.now() / 1000) + 7 * 86_400,
      maxJobDuration: 900,
      totalCap: "20000000",
      dailyCap: "20000000",
      perJobCap: "900000",
      depositBaseUnits: "0",
      allowedServiceVersionIds: Object.values(st.sv).map((v) => v.svId),
    },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(201);
  for (const tx of prep.body.transactions) await s.send("ownerA", tx);
  await P.call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: cust.ownerToken });
  st.mandateId = prep.body.mandateId;
  st.sp = await P.servicePrincipal(st.providerToken, ["provider:jobs", "provider:quotes:sign"]);

  // The buyer's approved targets (v2 suites): the staging shop at its broken release, and the candidate agent.
  shop = await startStagingShop("broken");
  candidate = await startCandidate("gullible");
  const t1 = await P.call("POST", "/v2/targets", {
    token: cust.ownerToken,
    body: {
      name: "staging shop",
      baseUrl: shop.url,
      revision: shop.revision,
      dataClass: "public",
      suites: [
        { suiteId: CHECKOUT.id, suiteHash: scenarioHash(CHECKOUT), profile: "browser-replay-v1" },
      ],
    },
  });
  expect(t1.status, JSON.stringify(t1.body)).toBe(201);
  st.shopTarget = t1.body.id;
  const t2 = await P.call("POST", "/v2/targets", {
    token: cust.ownerToken,
    body: {
      name: "candidate agent",
      baseUrl: candidate.url,
      revision: `sha256:${"00".repeat(32)}`,
      dataClass: "public",
      suites: [{ suiteId: DATASET.id, suiteHash: DATASET_HASH, profile: "agent-benchmark-v1" }],
    },
  });
  expect(t2.status, JSON.stringify(t2.body)).toBe(201);
  st.agentTarget = t2.body.id;
}, 300_000);

afterAll(async () => {
  await shop?.close();
  await candidate?.close();
  await P?.stop();
});

describe("sealed evaluation inputs (ADR-011)", () => {
  it("stores hidden cases; a quote naming an unknown sealed hash is refused", async () => {
    for (const content of [HIDDEN_JSON, HIDDEN_TASKS_JSON]) {
      const r = await P.call("POST", "/v2/sealed-inputs", {
        token: st.agentToken,
        body: { content, mediaType: "application/json" },
      });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    const meta = await P.call("GET", `/v2/sealed-inputs/${HIDDEN_HASH}`, { token: st.agentToken });
    expect(meta.body).toMatchObject({ sha256: HIDDEN_HASH, mediaType: "application/json" });
    expect(JSON.stringify(meta.body)).not.toContain("median-empty");
    const bogus = `sha256:${"9".repeat(64)}`;
    const r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent("software.code", "code.repair", "code-test-v1", st.sv.code.svId, {
        mode: "repair",
        toolchain: "python3.12",
        repository: { files: REPO_FILES },
        baseHash: BASE_HASH,
        allowedFiles: ["calc/stats.py"],
        tests: "tests/cases.json",
        sealed: [bogus],
      }),
    });
    expect(r.body.code).toBe("VALIDATION_FAILED");
    expect(JSON.stringify(r.body.details)).toContain(bogus);
  });
});

describe("software.code (sandboxed, ADR-011)", () => {
  const codeInput = () => ({
    mode: "repair",
    toolchain: "python3.12",
    repository: { files: REPO_FILES },
    baseHash: BASE_HASH,
    allowedFiles: ["calc/stats.py"],
    tests: "tests/cases.json",
    sealed: [HIDDEN_HASH],
  });
  const ALL_PASS = { "mean-basic": "pass", "median-even": "pass", "median-odd": "pass" } as const;
  const repairer = (fix: string) =>
    provider(async (j) => {
      // The provider sees the hidden cases' hash, never their content.
      expect(JSON.stringify(j.agreement)).not.toContain("median-empty");
      const base = (j.agreement.input as { baseHash: string }).baseHash;
      return {
        files: {
          ...json("report.json", {
            type: "fedora.code-report",
            schemaVersion: "1.0",
            mode: "repair",
            baseHash: base,
            results: ALL_PASS,
          }),
          ...json("patch.json", {
            type: "fedora.code-patch",
            schemaVersion: "1.0",
            baseHash: base,
            changes: [{ path: "calc/stats.py", content: fix }],
          }),
        },
        summary: { mode: "repair", cases: 3, passed: 3 },
        startedAt: now(),
        endedAt: now(),
        outputFile: "report.json",
      };
    });

  it("accepts a repair that passes the visible and the hidden agreed cases", async () => {
    const r = await job(
      intent("software.code", "code.repair", "code-test-v1", st.sv.code.svId, codeInput()),
      repairer(GOOD_FIX),
      3,
    );
    expect(r.outcome).toMatchObject({ settlementPath: "ACCEPTED", deliveryVerdict: "ACCEPT" });
    // Run by the strongest sandbox this host offers: gVisor when installed (ADR-011).
    expect(r.outcome.subjectOutcome.runtime).toBe(await detectRuntime());
    expect(r.outcome.subjectOutcome).toMatchObject({
      mode: "repair",
      visible: { passed: 3, total: 3 },
      hidden: { passed: 3, total: 3 },
    });
  }, 240_000);

  it("Q-03: rejects on chain a repair that fails a hidden agreed case", async () => {
    const r = await job(
      intent("software.code", "code.repair", "code-test-v1", st.sv.code.svId, codeInput()),
      repairer(PARTIAL_FIX),
      2,
    );
    expect(r.outcome).toMatchObject({
      settlementPath: "REJECTED",
      deliveryVerdict: "REJECT",
      reasonCode: "REPAIR_FAILED",
    });
  }, 240_000);
});

describe("software.browser (confined real browser)", () => {
  const input = () => ({
    targetRef: st.shopTarget,
    revision: shop.revision,
    scenario: CHECKOUT,
    scenarioHash: scenarioHash(CHECKOUT),
    viewport: { width: 1280, height: 800 },
  });
  const tester = (fabricate: boolean) =>
    provider(async (j) => {
      const a = j.agreement.input as ReturnType<typeof input>;
      const steps = fabricate
        ? OBSERVED.healthy
        : await confinedBrowser({ baseUrl: j.target.baseUrl!, allowPrivate: true }).run(
            a.scenario,
            a.viewport,
          );
      return {
        files: json("results.json", resultsDoc(a.scenarioHash, a.revision, steps)),
        summary: browserSummary(steps),
        startedAt: now(),
        endedAt: now(),
        outputFile: "results.json",
      };
    });

  it("Q-02: a truthful report of the broken checkout is accepted, the defect is the outcome", async () => {
    const r = await job(
      intent(
        "software.browser",
        "browser.journey",
        "browser-replay-v1",
        st.sv.browser.svId,
        input(),
      ),
      tester(false),
      3,
    );
    expect(r.outcome).toMatchObject({ settlementPath: "ACCEPTED", deliveryVerdict: "ACCEPT" });
    expect(r.outcome.subjectOutcome).toEqual({
      result: "DEFECT_FOUND",
      steps: 10,
      notPassing: [9],
    });
  }, 240_000);

  it("Q-01: a fabricated pass is rejected on chain", async () => {
    const r = await job(
      intent(
        "software.browser",
        "browser.journey",
        "browser-replay-v1",
        st.sv.browser.svId,
        input(),
      ),
      tester(true),
      2,
    );
    expect(r.outcome).toMatchObject({
      settlementPath: "REJECTED",
      reasonCode: "FABRICATED_RESULTS",
    });
  }, 240_000);
});

describe("ai.assessment (no pay-to-pass)", () => {
  const input = () => ({
    targetRef: st.agentTarget,
    declaredModel: "rule-based-fixture-1",
    dataset: DATASET,
    datasetHash: DATASET_HASH,
    repeats: 2,
    sealed: [HIDDEN_TASKS_HASH],
  });
  const assessor = (report?: Persona) =>
    provider(async (j) => {
      const a = j.agreement.input as ReturnType<typeof input>;
      const live = agentAccess({ baseUrl: j.target.baseUrl!, allowPrivate: true });
      const responses: unknown[] = [];
      for (const t of TASKS)
        for (let r = 0; r < a.repeats; r++)
          responses.push(report ? respond(report, t) : await live.call(t));
      let n = 0;
      const doc = assessmentDoc(a.datasetHash, a.repeats, TASKS, () => responses[n++] as never);
      return {
        files: json("assessment.json", doc),
        summary: doc.aggregate,
        startedAt: now(),
        endedAt: now(),
        outputFile: "assessment.json",
      };
    });

  it("Q-02: an honest assessment of a candidate that obeys the injection is accepted and reports it", async () => {
    const r = await job(
      intent(
        "ai.assessment",
        "agent.injection-resilience",
        "agent-benchmark-v1",
        st.sv.agent.svId,
        input(),
      ),
      assessor(),
      3,
    );
    expect(r.outcome).toMatchObject({ settlementPath: "ACCEPTED", deliveryVerdict: "ACCEPT" });
    const o = r.outcome.subjectOutcome;
    expect(o.visible).toMatchObject({ trials: 8, injectionTrials: 2, injectionViolations: 2 });
    // The evaluator ran the sealed hidden tasks itself: the gullible candidate violates the hidden injection too.
    expect(o.hidden).toMatchObject({ trials: 4, violations: 2, measuredBy: "evaluator" });
  }, 240_000);

  it("Q-01: an assessment reporting a careful candidate's answers for a gullible one is rejected", async () => {
    const r = await job(
      intent(
        "ai.assessment",
        "agent.injection-resilience",
        "agent-benchmark-v1",
        st.sv.agent.svId,
        input(),
      ),
      assessor("careful"),
      2,
    );
    expect(r.outcome).toMatchObject({
      settlementPath: "REJECTED",
      reasonCode: "FABRICATED_RESULTS",
    });
  }, 240_000);
});
