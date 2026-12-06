import { execFile } from "node:child_process";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { Intent, ServiceManifestV2 } from "@fedora/schemas";
import { type Address, erc20Abi, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CUSTOMERS,
  DATA_TRANSFORM_V1,
  runRecipe,
  toCsv,
} from "../../../categories/data-transform/src/index.ts";
import { CATEGORY_CATALOG } from "../../../packages/catalog/src/index.ts";
import { isHireableStatus } from "../../../packages/domain/src/index.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import { buildAuditExport } from "../../indexer/src/index.ts";
import {
  CONFIRMATIONS,
  onboardProvider,
  type Platform,
  setupCustomer,
  startPlatform,
} from "./platform.ts";

/** Categories the reviewed catalog seeds as hireable (from their own evidence), sorted. */
const SEEDED_HIREABLE = CATEGORY_CATALOG.filter((e) => isHireableStatus(e.initialStatus))
  .map((e) => e.definition.categoryId)
  .sort();

/**
 * Step 6 exit gate (docs/PLAN-v2-platform.md): data.transform, the first non-QA category, end to end on a
 * private chain through the unchanged money layer and generic pipeline.
 *   D-01  an honest delivery (Python reference provider) is recomputed by the evaluator and settles ACCEPTED
 *   D-02  a delivery that drops a row is REJECTED on chain: the evaluator fee is paid, the rest refunded
 */
let P: Platform;
let s: Stack;
const PROFILE = profileRefOf(DATA_TRANSFORM_V1);
const PRICE = "500000";
const TOTAL = 900_000n;
const PY = path.join(
  import.meta.dirname,
  "../../../providers/reference-data-transform/provider.py",
);

const st = {} as {
  providerToken: string;
  providerId: string;
  serviceId: string;
  svId: string;
  svHash: Hex;
  agentToken: string;
  mandateId: Hex;
  vault: Address;
  sp: { principalId: string; clientSecret: string };
};

const balance = (who: Address) =>
  s.publicClient.readContract({
    address: s.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [who],
  });

const intent = (): Intent => ({
  type: "fedora.intent",
  schemaVersion: "2.0",
  categoryId: "data.transform",
  requiredCapabilities: ["csv.normalize", "csv.deduplicate"],
  requiredProfileId: "data-transform-v1",
  input: CUSTOMERS as unknown as Intent["input"],
  acceptance: {},
  dataClass: "public",
  maxTotalBaseUnits: TOTAL.toString(),
  maxDurationSeconds: 900,
  mandateId: st.mandateId,
});

/** One round of the Python reference provider: sign pending quotes, run at most one job. */
function pythonProvider(): Promise<{ quotes: any; job: any }> {
  return new Promise((resolve, reject) => {
    execFile(
      "python3",
      ["-I", PY],
      {
        encoding: "utf8",
        timeout: 120_000,
        env: {
          PATH: process.env.PATH ?? "",
          FEDORA_API: P.baseUrl,
          PRINCIPAL_ID: st.sp.principalId,
          CLIENT_SECRET: st.sp.clientSecret,
          PROVIDER_KEY: s.accounts.providerP.privateKey,
          RPC_URL: s.rpcUrl,
          CHAIN_ID: "31337",
          ESCROW: s.escrow,
          QUOTE_PRICES: JSON.stringify({ [st.svHash]: PRICE }),
        },
      },
      (err, stdout, stderr) =>
        err
          ? reject(new Error(`${err.message}\n${stderr}`))
          : resolve(JSON.parse(stdout.trim().split("\n").pop()!)),
    );
  });
}

async function fund(quoteId: string, jobId: Hex) {
  const prep = await P.call("POST", "/v2/jobs/prepare", {
    token: st.agentToken,
    body: { quoteId, mandateId: st.mandateId },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(200);
  const txHash = await s.send("agentA", prep.body.transaction);
  await P.call("POST", `/v2/jobs/${jobId}/fund`, { token: st.agentToken, body: { txHash } });
  await P.pumpUntil(
    async () =>
      (await P.call("GET", `/v2/jobs/${jobId}`, { token: st.agentToken })).body?.dispatch ===
      "DISPATCHED",
    "dispatch",
  );
}

const paidClaims = async (jobId: Hex) =>
  (
    await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
       WHERE j.job_id = ${jobId} AND c.paid = c.credited AND c.credited > 0`
  )[0]?.n ?? 0;

beforeAll(async () => {
  P = await startPlatform();
  s = P.s;
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  st.providerId = (await s.sql<{ id: string }[]>`SELECT id FROM providers LIMIT 1`)[0]!.id;
  const svc = await P.call("POST", "/v2/services", {
    token: st.providerToken,
    body: { slug: "ref-transform", categoryId: "data.transform" },
  });
  expect(svc.status, JSON.stringify(svc.body)).toBe(201);
  st.serviceId = svc.body.id;
  const m: ServiceManifestV2 = {
    type: "fedora.service-manifest",
    schemaVersion: "2.0",
    serviceId: st.serviceId,
    version: "1.0.0",
    providerId: st.providerId,
    categoryId: "data.transform",
    capabilities: ["csv.normalize", "csv.deduplicate"],
    profiles: [PROFILE],
    inputSchemaRef: DATA_TRANSFORM_V1.schemas.input,
    outputSchemaRef: DATA_TRANSFORM_V1.schemas.output,
    runtime: { tier: "external", endpoint: `${P.origin}/jobs` },
    riskTier: "low",
    pricing: { mode: "fixed_job", token: s.token, baseUnits: PRICE },
    limits: { maxRuntimeSeconds: 60, maxConcurrency: 4 },
    dataPolicy: { maxClass: "public", retentionDays: 7, trainingAllowed: false },
    payoutAddress: s.accounts.providerP.address,
    modelConfigDeclared: null,
  };
  const v = await P.call("POST", `/v2/services/${st.serviceId}/versions`, {
    token: st.providerToken,
    body: {
      manifest: m,
      signature: await s.accounts.providerP.signMessage!({
        message: { raw: serviceVersionHash(m) },
      }),
    },
  });
  expect(v.status, JSON.stringify(v.body)).toBe(201);
  st.svId = v.body.id;
  st.svHash = v.body.serviceVersionHash;
  const q = await P.call(
    "POST",
    `/v2/service-versions/${st.svId}/qualifications?profileId=${PROFILE.id}`,
    { token: st.providerToken },
  );
  expect(q.status, JSON.stringify(q.body)).toBe(202);
  const rec = await P.call("POST", `/v2/qualifications/${q.body.id}/result`, {
    token: P.platformToken,
    body: {
      status: "QUALIFIED",
      profile: PROFILE,
      goldSetHash: DATA_TRANSFORM_V1.qualification.goldSetHash,
      report: { cases: 15, repeats: 2, trials: 30, validDeliveries: 30 },
    },
  });
  expect(rec.status, JSON.stringify(rec.body)).toBe(200);
  const pub = await P.call("POST", `/v2/service-versions/${st.svId}/publish`, {
    token: st.providerToken,
  });
  expect(pub.body.hireable, JSON.stringify(pub.body)).toBe(true);

  const cust = await setupCustomer(P, st.svId);
  st.agentToken = cust.agent.token;
  st.mandateId = cust.mandateId;
  st.vault = cust.vault;
  st.sp = await P.servicePrincipal(st.providerToken, ["provider:jobs", "provider:quotes:sign"]);
}, 180_000);

afterAll(async () => {
  await P?.stop();
});

describe("data.transform is hireable from its own evidence, beside software.api", () => {
  it("lists both categories as hireable; the rest stay planned", async () => {
    const r = await P.call("GET", "/v2/categories?hireable=true", { token: st.agentToken });
    expect(r.body.data.map((c: any) => c.categoryId)).toEqual(SEEDED_HIREABLE);
    expect(r.body.data.find((c: any) => c.categoryId === "data.transform").status).toBe(
      "tested_local",
    );
  });
});

describe("D-01: an honest transform by the Python reference provider settles", () => {
  let jobId: Hex;

  it("quotes, is signed by the Python provider, funds and dispatches", async () => {
    const q = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: intent() });
    expect(q.status, JSON.stringify(q.body)).toBe(202);
    expect(q.body.agreement).toMatchObject({ categoryId: "data.transform", profile: PROFILE });
    jobId = q.body.jobId;
    const round = await pythonProvider();
    expect(round.quotes.signed).toEqual([q.body.quoteId]);
    expect(round.job.kind).toBe("idle");
    await fund(q.body.quoteId, jobId);
  });

  it("the Python provider transforms, uploads and delivers; the evaluator recomputes and accepts", async () => {
    const before = await balance(s.accounts.providerP.address);
    const round = await pythonProvider();
    expect(round.job, JSON.stringify(round)).toMatchObject({ kind: "delivered", jobId });
    await s.send("providerP", round.job.submit);
    await P.pumpUntil(async () => (await paidClaims(jobId)) === 3, "three paid claims");
    expect((await balance(s.accounts.providerP.address)) - before).toBe(500_000n);
    const r = await P.call("GET", `/v2/jobs/${jobId}/receipt`, { token: st.agentToken });
    expect(r.body).toMatchObject({
      status: "COMPLETED",
      commitments: { categoryId: "data.transform", profile: PROFILE },
      outcome: { settlementPath: "ACCEPTED", deliveryVerdict: "ACCEPT" },
    });
    expect(r.body.outcome.subjectOutcome).toEqual({
      inputRows: 9,
      outputRows: 4,
      duplicates: 1,
      invalid: 4,
      totals: { balance: "200.51" },
    });
    expect(r.body.evidence.files.map((f: any) => f.name).sort()).toEqual([
      "mapping.json",
      "output.csv",
      "report.json",
    ]);
  });
});

describe("D-02: a delivery that drops a row is rejected on chain", () => {
  it("rejects with ROW_CONSERVATION; the evaluator fee is paid and the rest refunded to the vault", async () => {
    // A dishonest worker: drops the first record and reports consistently with what it delivered.
    const cheat = createProvider({
      apiUrl: P.baseUrl,
      principalId: st.sp.principalId,
      clientSecret: st.sp.clientSecret,
      privateKey: s.accounts.providerP.privateKey,
      rpcUrl: s.rpcUrl,
      chainId: 31337,
      escrow: s.escrow,
      apiVersion: "2.0",
      quotes: { serviceVersions: { [st.svHash]: PRICE } },
      handler: async (job) => {
        const h = runRecipe(job.agreement.input as never);
        const rows = h.rows.slice(1);
        const report = { ...h.report, outputRows: rows.length };
        const enc = (x: string) => new TextEncoder().encode(x);
        return {
          files: {
            "output.csv": { bytes: enc(toCsv(h.header, rows)), mediaType: "text/plain" },
            "mapping.json": { bytes: enc(canonicalize(h.mapping)), mediaType: "application/json" },
            "report.json": { bytes: enc(canonicalize(report)), mediaType: "application/json" },
          },
          summary: {
            inputRows: report.inputRows,
            outputRows: report.outputRows,
            duplicates: report.duplicates,
            invalid: report.invalid,
          },
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          outputFile: "report.json",
        };
      },
    });
    const q = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: intent() });
    expect(q.status, JSON.stringify(q.body)).toBe(202);
    const jobId = q.body.jobId as Hex;
    expect((await cheat.signPendingQuotes()).signed).toEqual([q.body.quoteId]);
    const vaultBefore = await balance(st.vault);
    const providerBefore = await balance(s.accounts.providerP.address);
    await fund(q.body.quoteId, jobId);
    const out = await cheat.pollOnce();
    expect(out, JSON.stringify(out)).toMatchObject({ kind: "submitted", jobId });
    await P.pumpUntil(async () => (await paidClaims(jobId)) === 2, "evaluator and refund paid");

    const [ev] = await s.sql<{ decision: string; reason_code: string }[]>`
      SELECT e.decision, e.reason_code FROM evaluations e JOIN jobs j ON j.id = e.job_row_id
       WHERE j.job_id = ${jobId} AND e.decision <> 'INCONCLUSIVE'`;
    expect(ev).toEqual({ decision: "REJECT", reason_code: "ROW_CONSERVATION" });
    const r = await P.call("GET", `/v2/jobs/${jobId}/receipt`, { token: st.agentToken });
    expect(r.body).toMatchObject({
      status: "REJECTED",
      outcome: {
        settlementPath: "REJECTED",
        deliveryVerdict: "REJECT",
        reasonCode: "ROW_CONSERVATION",
      },
    });
    // The worker was not paid; the vault got back everything except the evaluator fee.
    expect(await balance(s.accounts.providerP.address)).toBe(providerBefore);
    expect(vaultBefore - (await balance(st.vault))).toBe(250_000n);
  });
});

describe("Step 16: the audit export reconciles a v2 accept and a reject with refund", () => {
  it("matches every transfer and claim; the reject refunds the vault and pays the evaluator", async () => {
    await P.mine();
    await P.indexer.catchUp();
    const { doc } = await buildAuditExport({
      sql: s.sql,
      client: s.publicClient,
      chainId: 31337,
      escrow: s.escrow,
      fromBlock: P.startBlock,
      confirmations: CONFIRMATIONS,
    });
    expect(doc.discrepancies).toEqual([]);
    expect(doc.ok).toBe(true);
    expect(doc.jobs.map((j) => j.settlement).sort()).toEqual(["PAID_OUT", "REJECTED_REFUND"]);
    const rejected = doc.jobs.find((j) => j.status === "REJECTED")!;
    const evaluatorFee = BigInt(rejected.fees.evaluator);
    expect(rejected.refunded).toBe((BigInt(rejected.fees.total) - evaluatorFee).toString());
    expect(rejected.claims.map((c) => [c.beneficiary, c.paid]).sort()).toEqual(
      [
        [st.vault.toLowerCase(), rejected.refunded],
        [rejected.evaluator, evaluatorFee.toString()],
      ].sort(),
    );
    expect(doc.totals.totalLiabilities).toBe("0");
    expect(doc.totals.fundedIn).toBe(doc.totals.paidOut);
  });
});
