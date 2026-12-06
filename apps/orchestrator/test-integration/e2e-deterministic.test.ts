import { execFile } from "node:child_process";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import {
  fedoraVaultAbi,
  quoteFromAgreement,
  quoteTypedData,
  serviceVersionHash,
} from "@fedora/qday";
import type { Intent, ProfileVersionDocument, ServiceManifestV2 } from "@fedora/schemas";
import {
  type Address,
  type BaseError,
  ContractFunctionRevertedError,
  erc20Abi,
  type Hex,
} from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COMPUTE_REPLAY_V1,
  outputsOf,
  runComputation,
  SALES_BY_REGION,
} from "../../../categories/compute-batch/src/index.ts";
import {
  DATA_PROVENANCE_V1,
  EU_PRICES,
  type ProvenanceInput,
  retrieve,
  startSyntheticSource,
  summaryOf,
  syntheticPrices,
} from "../../../categories/data-retrieve/src/index.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import { onboardProvider, type Platform, setupCustomer, startPlatform } from "./platform.ts";

/**
 * Step 7 exit gate (docs/PLAN-v2-platform.md), on a private chain, through the unchanged money layer:
 *   C-01  compute.batch: an honest Python provider is accepted; a wrong computation is rejected on chain
 *   D-03  data.retrieve: an unlicensed source is ineligible (no quote); a stale record is rejected on chain;
 *         an honest Python retrieval from a live synthetic source is accepted with no completeness claim
 */
let P: Platform;
let s: Stack;
let source: Awaited<ReturnType<typeof startSyntheticSource>>;
const PRICE = "300000";
const ROOT = path.join(import.meta.dirname, "../../..");

const st = {} as {
  providerToken: string;
  providerId: string;
  agentToken: string;
  mandateId: Hex;
  /** The first mandate: approves compute.batch only. */
  computeOnlyMandateId: Hex;
  ownerToken: string;
  vault: Address;
  sp: { principalId: string; clientSecret: string };
  compute: { svId: string; svHash: Hex };
  retrieve: { svId: string; svHash: Hex };
};

const balance = (who: Address) =>
  s.publicClient.readContract({
    address: s.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [who],
  });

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
  expect(svc.status, JSON.stringify(svc.body)).toBe(201);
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
    {
      token: st.providerToken,
    },
  );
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
  expect(pub.body.hireable, JSON.stringify(pub.body)).toBe(true);
  return { svId: v.body.id as string, svHash: v.body.serviceVersionHash as Hex };
}

const intent = (
  categoryId: string,
  caps: string[],
  profileId: string,
  svId: string,
  input: unknown,
): Intent => ({
  type: "fedora.intent",
  schemaVersion: "2.0",
  categoryId,
  requiredCapabilities: caps,
  requiredProfileId: profileId,
  serviceVersionId: svId,
  input: input as Intent["input"],
  acceptance: {},
  dataClass: "public",
  maxTotalBaseUnits: "700000",
  maxDurationSeconds: 900,
  mandateId: st.mandateId,
});

async function quoteAndFund(i: Intent, sign: () => Promise<unknown>) {
  const q = await P.call("POST", "/v2/quotes", { token: st.agentToken, body: i });
  expect(q.status, JSON.stringify(q.body)).toBe(202);
  await sign();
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
  return { jobId, quoteId: q.body.quoteId as string };
}

/** One round of a Python reference provider (quotes, then at most one job). */
function python(script: string, svHash: Hex): Promise<{ quotes: any; job: any }> {
  return new Promise((resolve, reject) => {
    execFile(
      "python3",
      ["-I", path.join(ROOT, script)],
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
          QUOTE_PRICES: JSON.stringify({ [svHash]: PRICE }),
          // The local synthetic source is on 127.0.0.1: allowed for this test only.
          ALLOW_PRIVATE_SOURCES: "1",
        },
      },
      (e, out, err) =>
        e
          ? reject(new Error(`${e.message}\n${err}`))
          : resolve(JSON.parse(out.trim().split("\n").pop()!)),
    );
  });
}

const settled = async (jobId: Hex, claims: number) =>
  P.pumpUntil(async () => {
    const r = await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
       WHERE j.job_id = ${jobId} AND c.paid = c.credited AND c.credited > 0`;
    return (r[0]?.n ?? 0) === claims;
  }, `${claims} paid claims`);

const receipt = async (jobId: Hex) =>
  (await P.call("GET", `/v2/jobs/${jobId}/receipt`, { token: st.agentToken })).body;

/** A dishonest TypeScript worker that delivers whatever `files` returns for the job. */
const cheat = (
  svHash: Hex,
  deliver: (agreement: any) => {
    files: Record<string, string>;
    summary: Record<string, unknown>;
    outputFile: string;
  },
) =>
  createProvider({
    apiUrl: P.baseUrl,
    principalId: st.sp.principalId,
    clientSecret: st.sp.clientSecret,
    privateKey: s.accounts.providerP.privateKey,
    rpcUrl: s.rpcUrl,
    chainId: 31337,
    escrow: s.escrow,
    apiVersion: "2.0",
    quotes: { serviceVersions: { [svHash]: PRICE } },
    handler: async (job) => {
      const d = deliver(job.agreement);
      return {
        files: Object.fromEntries(
          Object.entries(d.files).map(([n, t]) => [
            n,
            { bytes: new TextEncoder().encode(t), mediaType: "application/json" as const },
          ]),
        ),
        summary: d.summary as never,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        outputFile: d.outputFile,
      };
    },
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
    14,
  );
  st.retrieve = await publish(
    "ref-retrieve",
    "data.retrieve",
    ["data.retrieve"],
    DATA_PROVENANCE_V1,
    15,
  );
  const cust = await setupCustomer(P, st.compute.svId, {
    totalCap: "10000000",
    perJobCap: "700000",
  });
  st.agentToken = cust.agent.token;
  st.vault = cust.vault;
  st.computeOnlyMandateId = cust.mandateId;
  st.ownerToken = cust.ownerToken;
  // One mandate cannot name a version created later, so the customer approves both through a second one.
  const prep = await P.call("POST", "/v1/mandates/prepare", {
    token: cust.ownerToken,
    body: {
      ownerAddress: s.accounts.ownerA.address,
      agentAddress: s.accounts.agentA.address,
      validUntil: Math.floor(Date.now() / 1000) + 7 * 86_400,
      maxJobDuration: 900,
      totalCap: "10000000",
      dailyCap: "10000000",
      perJobCap: "700000",
      depositBaseUnits: "0",
      allowedServiceVersionIds: [st.compute.svId, st.retrieve.svId],
    },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(201);
  for (const tx of prep.body.transactions) await s.send("ownerA", tx);
  await P.call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: cust.ownerToken });
  st.mandateId = prep.body.mandateId;
  st.sp = await P.servicePrincipal(st.providerToken, ["provider:jobs", "provider:quotes:sign"]);
  // The source signs its own records; its key is named in the agreement.
  source = await startSyntheticSource("acme-prices", `0x${"5a".repeat(32)}`, {
    price: syntheticPrices(Math.floor(Date.now() / 1000) + 300),
  });
}, 240_000);

afterAll(async () => {
  await source?.close();
  await P?.stop();
});

describe("C-01: compute.batch", () => {
  it("an honest Python computation is recomputed by the evaluator and accepted", async () => {
    const i = intent(
      "compute.batch",
      ["compute.aggregate"],
      "compute-replay-v1",
      st.compute.svId,
      SALES_BY_REGION,
    );
    const { jobId } = await quoteAndFund(i, () =>
      python("providers/reference-compute/provider.py", st.compute.svHash),
    );
    const round = await python("providers/reference-compute/provider.py", st.compute.svHash);
    expect(round.job, JSON.stringify(round)).toMatchObject({ kind: "delivered", jobId });
    await s.send("providerP", round.job.submit);
    await settled(jobId, 3);
    const r = await receipt(jobId);
    expect(r.outcome).toMatchObject({ settlementPath: "ACCEPTED", deliveryVerdict: "ACCEPT" });
    expect(r.outcome.subjectOutcome).toMatchObject({
      computation: "group-sum-v1",
      inputRows: 8,
      outputs: 6,
    });
  });

  it("a wrong computation is rejected on chain (RESULT_MISMATCH)", async () => {
    const worker = cheat(st.compute.svHash, (a) => {
      const res = runComputation(a.input);
      (res.results as any).groups[0].sums.amount = "0.00";
      return {
        files: { "results.json": canonicalize(res) },
        summary: {
          computation: res.computation,
          inputRows: res.inputRows,
          outputs: outputsOf(res),
        },
        outputFile: "results.json",
      };
    });
    const i = intent(
      "compute.batch",
      ["compute.aggregate"],
      "compute-replay-v1",
      st.compute.svId,
      SALES_BY_REGION,
    );
    const providerBefore = await balance(s.accounts.providerP.address);
    const { jobId } = await quoteAndFund(i, () => worker.signPendingQuotes());
    expect((await worker.pollOnce()).kind).toBe("submitted");
    await settled(jobId, 2);
    expect((await receipt(jobId)).outcome).toMatchObject({
      settlementPath: "REJECTED",
      deliveryVerdict: "REJECT",
      reasonCode: "RESULT_MISMATCH",
    });
    expect(await balance(s.accounts.providerP.address)).toBe(providerBefore);
  });
});

describe("D-03: data.retrieve", () => {
  const input = (): ProvenanceInput => ({
    ...EU_PRICES,
    sources: [
      {
        sourceId: "acme-prices",
        baseUrl: source.url,
        license: "synthetic",
        sourceKey: source.address,
      },
    ],
  });

  it("an unlicensed source is ineligible: refused before any quote", async () => {
    const before = (await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!.n;
    const bad = {
      ...input(),
      sources: [{ sourceId: "scraped-shop", baseUrl: source.url, license: "unknown" }],
    };
    const r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent("data.retrieve", ["data.retrieve"], "data-provenance-v1", st.retrieve.svId, bad),
    });
    expect(r.body.code).toBe("VALIDATION_FAILED");
    expect((await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!.n).toBe(
      before,
    );
  });

  it("an honest Python retrieval of signed records is accepted, claiming no completeness", async () => {
    const i = intent(
      "data.retrieve",
      ["data.retrieve"],
      "data-provenance-v1",
      st.retrieve.svId,
      input(),
    );
    const { jobId } = await quoteAndFund(i, () =>
      python("providers/reference-data-retrieve/provider.py", st.retrieve.svHash),
    );
    const round = await python("providers/reference-data-retrieve/provider.py", st.retrieve.svHash);
    expect(round.job, JSON.stringify(round)).toMatchObject({ kind: "delivered", jobId });
    await s.send("providerP", round.job.submit);
    await settled(jobId, 3);
    const r = await receipt(jobId);
    expect(r.outcome).toMatchObject({ settlementPath: "ACCEPTED", deliveryVerdict: "ACCEPT" });
    expect(r.outcome.subjectOutcome).toMatchObject({
      records: 3,
      established: ["license", "freshness", "source-signature-on-every-record"],
      notAssessed: ["completeness", "accuracy-of-source-data"],
    });
  });

  it("a stale record is rejected on chain (STALE_DATA)", async () => {
    const worker = cheat(st.retrieve.svHash, (a) => {
      // Deliver every record, ignoring maxAgeSeconds: the stale SHELF-04 is included.
      const everything = { ...a.input, query: { ...a.input.query, maxAgeSeconds: 31_536_000 } };
      const d = retrieve(everything, { "acme-prices": source.records.price! }, a.deliveryDeadline);
      return {
        files: { "dataset.json": canonicalize(d) },
        summary: summaryOf(d.records),
        outputFile: "dataset.json",
      };
    });
    const i = intent(
      "data.retrieve",
      ["data.retrieve"],
      "data-provenance-v1",
      st.retrieve.svId,
      input(),
    );
    const { jobId } = await quoteAndFund(i, () => worker.signPendingQuotes());
    expect((await worker.pollOnce()).kind).toBe("submitted");
    await settled(jobId, 2);
    expect((await receipt(jobId)).outcome).toMatchObject({
      settlementPath: "REJECTED",
      deliveryVerdict: "REJECT",
      reasonCode: "STALE_DATA",
    });
  });
});

/**
 * Plan Step 16, cross-category security (PRD v2 §23 "agent tries spending across categories: same vault
 * caps; category permission not implied by another service approval"). The vault knows service versions,
 * not categories, so approving one category's service grants nothing in another, and one gross cap
 * covers every category the mandate allows. Each case is checked at the API and again on chain with a
 * correctly signed quote, so the API is not the only guard.
 */
describe("cross-category spending: one category's approval implies nothing; one cap covers all", () => {
  const retrieveInput = () => ({
    ...EU_PRICES,
    sources: [
      {
        sourceId: "acme-prices",
        baseUrl: source.url,
        license: "synthetic",
        sourceKey: source.address,
      },
    ],
  });

  /**
   * A provider-signed retrieve quote re-pointed at `mandateId` and sent straight to the vault, bypassing
   * the API. Returns the vault's revert error name, or "FUNDED".
   */
  async function fundOnChainUnder(mandateId: Hex): Promise<string> {
    const q = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: intent(
        "data.retrieve",
        ["data.retrieve"],
        "data-provenance-v1",
        st.retrieve.svId,
        retrieveInput(),
      ),
    });
    expect(q.status, JSON.stringify(q.body)).toBe(202);
    const quote = { ...quoteFromAgreement(q.body.agreement), mandateId };
    const signature = await s.accounts.providerP.signTypedData!(
      quoteTypedData(31337, quote) as never,
    );
    try {
      await s.publicClient.simulateContract({
        address: st.vault,
        abi: fedoraVaultAbi,
        functionName: "fundJob",
        args: [quote, signature],
        account: s.accounts.agentA.address,
      } as never);
      return "FUNDED";
    } catch (e) {
      const revert = (e as BaseError).walk((x) => x instanceof ContractFunctionRevertedError);
      return (
        (revert as ContractFunctionRevertedError | null)?.data?.errorName ?? (e as Error).message
      );
    }
  }

  it("a mandate approving compute.batch cannot buy data.retrieve, at the API or on chain", async () => {
    const r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: {
        ...intent(
          "data.retrieve",
          ["data.retrieve"],
          "data-provenance-v1",
          st.retrieve.svId,
          retrieveInput(),
        ),
        mandateId: st.computeOnlyMandateId,
      },
    });
    expect(r.status).toBe(403);
    expect(r.body.details.reasons).toEqual(["TUPLE_NOT_APPROVED"]);
    expect(await fundOnChainUnder(st.computeOnlyMandateId)).toBe("TupleNotAllowed");
  });

  it("one gross cap covers both categories: a compute job leaves too little for a retrieve job", async () => {
    // Approves both services; room for one job of either category, not one of each.
    const prep = await P.call("POST", "/v1/mandates/prepare", {
      token: st.ownerToken,
      body: {
        ownerAddress: s.accounts.ownerA.address,
        agentAddress: s.accounts.agentA.address,
        validUntil: Math.floor(Date.now() / 1000) + 7 * 86_400,
        maxJobDuration: 900,
        totalCap: "1000000",
        dailyCap: "1000000",
        perJobCap: "700000",
        depositBaseUnits: "0",
        allowedServiceVersionIds: [st.compute.svId, st.retrieve.svId],
      },
    });
    expect(prep.status, JSON.stringify(prep.body)).toBe(201);
    for (const tx of prep.body.transactions) await s.send("ownerA", tx);
    await P.call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: st.ownerToken });
    const capped = prep.body.mandateId as Hex;

    const compute = intent(
      "compute.batch",
      ["compute.statistics", "compute.aggregate"],
      "compute-replay-v1",
      st.compute.svId,
      SALES_BY_REGION,
    );
    const q = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: { ...compute, mandateId: capped },
    });
    expect(q.status, JSON.stringify(q.body)).toBe(202);
    await cheat(st.compute.svHash, () => {
      throw new Error("never delivers");
    }).signPendingQuotes();
    const fund = await P.call("POST", "/v2/jobs/prepare", {
      token: st.agentToken,
      body: { quoteId: q.body.quoteId, mandateId: capped },
    });
    expect(fund.status, JSON.stringify(fund.body)).toBe(200);
    await s.send("agentA", fund.body.transaction);
    const total =
      BigInt(q.body.agreement.price.worker) +
      BigInt(q.body.agreement.price.evaluator) +
      BigInt(q.body.agreement.price.platform);
    expect(total * 2n).toBeGreaterThan(1_000_000n);

    // The second category is refused by the API, and by the vault when the API is bypassed.
    const second = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: {
        ...intent(
          "data.retrieve",
          ["data.retrieve"],
          "data-provenance-v1",
          st.retrieve.svId,
          retrieveInput(),
        ),
        mandateId: capped,
      },
    });
    expect(second.status).toBe(403);
    expect(second.body.details.reasons).toContain("TOTAL_CAP_EXCEEDED");
    expect(await fundOnChainUnder(capped)).toBe("TotalCapExceeded");
  });
});
