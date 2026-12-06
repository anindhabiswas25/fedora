import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { Intent, ProfileVersionDocument, ServiceManifestV2 } from "@fedora/schemas";
import { type Address, erc20Abi, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DOCUMENT_GROUNDING_V1,
  type Extraction,
  extractionInput,
  extractionSummaryOf,
  honestExtraction,
  INVOICES,
} from "../../../categories/documents-extract/src/index.ts";
import {
  bundleFor,
  HARBOR_QUESTION,
  RESEARCH_SOURCE_V1,
  type ResearchReport,
  referenceReport,
  summaryOf,
} from "../../../categories/research-report/src/index.ts";
import { profileRefOf } from "../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import type { Stack } from "../../api/test-integration/harness.ts";
import { runCli } from "../../cli/src/main.ts";
import { onboardProvider, type Platform, setupCustomer, startPlatform } from "./platform.ts";

/**
 * Step 9 exit gate (docs/PLAN-v2-platform.md; ADR-012), on a private chain, through the unchanged money layer:
 *   H-01    research.report: no quote without a reviewer; with one, a delivery nobody reviews is never paid
 *           (the job expires and the vault is refunded); a decision after the deadline is refused
 *   H-02    the reviewer signs the exact approved verdict before the deadline: settled, reviewer recorded
 *   R-01    an unsupported citation is proposed REJECT; the reviewer cannot accept it and rejects on chain
 *   DOC-01  documents.extract: a wrong total is rejected on chain by the automated evaluator; an altered
 *           invoice is escalated to the reviewer, whose accepted verdict records the anomaly; an honest
 *           Python extraction is accepted; nothing is ever paid to an invoice's vendor
 */
let P: Platform;
let s: Stack;
const PRICE = "300000";
const ROOT = path.join(import.meta.dirname, "../../..");
const reviewer = privateKeyToAccount(generatePrivateKey());
const outsider = privateKeyToAccount(generatePrivateKey());

const st = {} as {
  providerToken: string;
  providerId: string;
  agentToken: string;
  ownerToken: string;
  mandateId: Hex;
  vault: Address;
  reviewerToken: string;
  outsiderToken: string;
  sp: { principalId: string; clientSecret: string };
  research: { svId: string; svHash: Hex };
  documents: { svId: string; svHash: Hex };
};

const balance = (who: Address) =>
  s.publicClient.readContract({
    address: s.token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [who],
  });
const chainNow = async () => Number((await s.publicClient.getBlock()).timestamp);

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
    riskTier: "supervised",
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
    { token: st.providerToken },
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

const RUBRIC =
  "Accept only if every material claim is supported by its excerpt and conflicting figures are disclosed.";

const intent = (
  categoryId: string,
  caps: string[],
  profileId: string,
  svId: string,
  input: unknown,
  review: boolean,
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
  ...(review ? { review: { reviewer: reviewer.address, rubric: RUBRIC } } : {}),
});
const researchIntent = (review = true) =>
  intent(
    "research.report",
    ["research.report"],
    "research-source-v1",
    st.research.svId,
    HARBOR_QUESTION,
    review,
  );
const documentIntent = (text: string, review: boolean) =>
  intent(
    "documents.extract",
    ["document.extract-fields"],
    "document-grounding-v1",
    st.documents.svId,
    extractionInput(text),
    review,
  );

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
  return { jobId, agreement: q.body.agreement };
}

/** A TypeScript worker that delivers whatever `deliver` returns for the job. */
const worker = (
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

const researcher = (tamper: (r: ResearchReport) => ResearchReport = (r) => r) =>
  worker(st.research.svHash, (a) => {
    const report = tamper(referenceReport(a.input));
    return {
      files: {
        "report.json": canonicalize(report as never),
        "sources.json": canonicalize(bundleFor(report) as never),
      },
      summary: summaryOf(report),
      outputFile: "report.json",
    };
  });

const extractor = (tamper: (e: Extraction) => Extraction) =>
  worker(st.documents.svHash, (a) => {
    const e = tamper(honestExtraction(a.input));
    return {
      files: { "extraction.json": canonicalize(e as never) },
      summary: extractionSummaryOf(e),
      outputFile: "extraction.json",
    };
  });

/** One round of the Python reference provider (quotes, then at most one job). */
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
        },
      },
      (e, out, err) =>
        e
          ? reject(new Error(`${e.message}\n${err}`))
          : resolve(JSON.parse(out.trim().split("\n").pop()!)),
    );
  });
}

const paidClaims = async (jobId: Hex) =>
  (
    await s.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM claims c JOIN jobs j ON j.id = c.job_row_id
       WHERE j.job_id = ${jobId} AND c.paid = c.credited AND c.credited > 0`
  )[0]?.n ?? 0;
const settled = (jobId: Hex, claims: number) =>
  P.pumpUntil(async () => (await paidClaims(jobId)) === claims, `${claims} paid claims`);
const receipt = async (jobId: Hex) =>
  (await P.call("GET", `/v2/jobs/${jobId}/receipt`, { token: st.agentToken })).body;

/** Delivers, then waits until the evaluator has opened the review; returns it as the reviewer sees it. */
async function openReview(jobId: Hex) {
  await P.pumpUntil(async () => {
    const [r] = await s.sql`SELECT 1 FROM reviews r JOIN jobs j ON j.id = r.job_row_id
                             WHERE j.job_id = ${jobId}`;
    return r !== undefined;
  }, "review opened");
  const list = await P.call("GET", "/v2/reviews?status=OPEN", { token: st.reviewerToken });
  const item = list.body.reviews.find((r: { jobId: string }) => r.jobId === jobId);
  expect(item, JSON.stringify(list.body)).toBeDefined();
  return (await P.call("GET", `/v2/reviews/${item.reviewId}`, { token: st.reviewerToken })).body;
}

/** The reviewer drafts, signs with their own wallet and submits a decision. */
async function decide(
  reviewId: string,
  body: { decision: "ACCEPT" | "REJECT"; reasonCode?: string; note: string },
  signer = reviewer,
) {
  const draft = await P.call("POST", `/v2/reviews/${reviewId}/draft`, {
    token: st.reviewerToken,
    body,
  });
  if (draft.status !== 200) return draft;
  const td = draft.body.typedData;
  const signature = await signer.signTypedData({
    ...td,
    message: { ...td.message, validUntil: BigInt(td.message.validUntil) },
  });
  return P.call("POST", `/v2/reviews/${reviewId}/decision`, {
    token: st.reviewerToken,
    body: { record: draft.body.record, signature },
  });
}

beforeAll(async () => {
  P = await startPlatform();
  s = P.s;
  const prov = await onboardProvider(P);
  st.providerToken = prov.providerToken;
  st.providerId = (await s.sql<{ id: string }[]>`SELECT id FROM providers LIMIT 1`)[0]!.id;
  st.research = await publish(
    "ref-research",
    "research.report",
    ["research.report"],
    RESEARCH_SOURCE_V1,
    16,
  );
  st.documents = await publish(
    "ref-documents",
    "documents.extract",
    ["document.extract-fields"],
    DOCUMENT_GROUNDING_V1,
    21,
  );
  // The reviewer and an outsider are humans with verified wallets and no tie to the provider.
  st.reviewerToken = await P.signIn(reviewer);
  st.outsiderToken = await P.signIn(outsider);
  const cust = await setupCustomer(P, st.documents.svId, {
    totalCap: "10000000",
    perJobCap: "700000",
  });
  st.agentToken = cust.agent.token;
  st.ownerToken = cust.ownerToken;
  st.vault = cust.vault;
  // The owner approves both services, with the platform evaluator and with the reviewer as evaluator.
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
      allowedServiceVersionIds: [st.research.svId, st.documents.svId],
      reviewers: [reviewer.address],
    },
  });
  expect(prep.status, JSON.stringify(prep.body)).toBe(201);
  for (const tx of prep.body.transactions) await s.send("ownerA", tx);
  await P.call("POST", `/v1/mandates/${prep.body.id}/sync`, { token: cust.ownerToken });
  st.mandateId = prep.body.mandateId;
  st.sp = await P.servicePrincipal(st.providerToken, ["provider:jobs", "provider:quotes:sign"]);
}, 240_000);

afterAll(async () => {
  await P?.stop();
});

describe("mandate: a reviewer tied to the provider is refused", () => {
  it("the provider's own wallet cannot be approved as reviewer", async () => {
    const ownerToken = await P.signIn(s.accounts.ownerA);
    const r = await P.call("POST", "/v1/mandates/prepare", {
      token: ownerToken,
      body: {
        ownerAddress: s.accounts.ownerA.address,
        agentAddress: s.accounts.agentA.address,
        validUntil: Math.floor(Date.now() / 1000) + 86_400,
        maxJobDuration: 900,
        totalCap: "1000000",
        dailyCap: "1000000",
        perJobCap: "700000",
        allowedServiceVersionIds: [st.research.svId],
        reviewers: [s.accounts.providerP.address],
      },
    });
    expect(r.status).toBe(403);
    expect(r.body.details.reasons).toEqual(
      expect.arrayContaining(["REVIEWER_IS_PROVIDER", "REVIEWER_IN_PROVIDER_ORG"]),
    );
  });
});

describe("H-01: no settlement on unreviewed subjective work", () => {
  it("a research report cannot be quoted without a reviewer", async () => {
    const before = (await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!.n;
    const r = await P.call("POST", "/v2/quotes", {
      token: st.agentToken,
      body: researchIntent(false),
    });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("VALIDATION_FAILED");
    expect(JSON.stringify(r.body.details)).toContain("REVIEW_REQUIRED");
    expect((await s.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quotes`)[0]!.n).toBe(
      before,
    );
  });

  it("a grounded report nobody reviews is never paid: expiry refunds the vault; a late decision is refused", async () => {
    const w = researcher();
    const { jobId, agreement } = await quoteAndFund(researchIntent(), () => w.signPendingQuotes());
    expect(agreement.evaluator.toLowerCase()).toBe(reviewer.address.toLowerCase());
    expect(agreement.review).toMatchObject({ mode: "a4-human-review", rubric: RUBRIC });
    expect((await w.pollOnce()).kind).toBe("submitted");
    const review = await openReview(jobId);
    // The automated checks pass, but they are only a proposal: nothing is signed by the platform.
    expect(review.proposal).toEqual({ decision: "ACCEPT", reasonCode: "DELIVERED" });
    const [{ n }] =
      (await s.sql`SELECT count(*)::int AS n FROM evaluations e JOIN jobs j ON j.id = e.job_row_id
                                  WHERE j.job_id = ${jobId}`) as unknown as [{ n: number }];
    expect(n).toBe(0);

    const providerBefore = await balance(s.accounts.providerP.address);
    const vaultBefore = await balance(st.vault);
    await P.rpc("evm_increaseTime", [agreement.reviewDeadline - (await chainNow()) + 1]);
    await P.mine();
    const late = await decide(review.reviewId, { decision: "ACCEPT", note: "Looks right." });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe("DEADLINE_EXPIRED");
    await settled(jobId, 1);
    const r = await receipt(jobId);
    expect(r.outcome).toMatchObject({ settlementPath: "EXPIRED", deliveryVerdict: null });
    expect(r.outcome.review).toMatchObject({
      reviewer: reviewer.address.toLowerCase(),
      status: "OPEN",
      decision: null,
      onNoDecision: "expire-refund",
    });
    expect(await balance(s.accounts.providerP.address)).toBe(providerBefore);
    expect((await balance(st.vault)) - vaultBefore).toBe(700_000n);
  });
});

describe("H-02: the reviewer signs the exact approved verdict before the deadline", () => {
  it("settles ACCEPTED with the reviewer recorded and paid the evaluator fee", async () => {
    const w = researcher();
    const { jobId } = await quoteAndFund(researchIntent(), () => w.signPendingQuotes());
    expect((await w.pollOnce()).kind).toBe("submitted");
    const review = await openReview(jobId);
    expect(review.rubric).toBe(RUBRIC);
    expect(review.files.map((f: { name: string }) => f.name)).toEqual([
      "report.json",
      "sources.json",
    ]);

    // Nobody else can read the review or its evidence.
    const peek = await P.call("GET", `/v2/reviews/${review.reviewId}`, {
      token: st.outsiderToken,
    });
    expect(peek.status).toBe(404);
    // A signature by another key is refused.
    const forged = await decide(review.reviewId, { decision: "ACCEPT", note: "Forged." }, outsider);
    expect(forged.status).toBe(403);

    const reviewerBefore = await balance(reviewer.address);
    const ok = await decide(review.reviewId, {
      decision: "ACCEPT",
      note: "Every material claim is supported by its excerpt; the 21 vs 17 percent conflict is disclosed.",
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const again = await decide(review.reviewId, { decision: "REJECT", note: "Changed my mind." });
    expect(again.status).toBe(409);

    await settled(jobId, 3);
    const r = await receipt(jobId);
    expect(r.outcome).toMatchObject({
      settlementPath: "ACCEPTED",
      deliveryVerdict: "ACCEPT",
      evaluator: reviewer.address.toLowerCase(),
    });
    expect(r.outcome.review).toMatchObject({
      reviewer: reviewer.address.toLowerCase(),
      status: "DECIDED",
      decision: "ACCEPT",
      automatedProposal: { decision: "ACCEPT", reasonCode: "DELIVERED" },
    });
    expect(r.outcome.subjectOutcome).toMatchObject({
      claims: 6,
      conflictsDisclosed: 1,
      notAssessed: [
        "whether-excerpts-support-claims",
        "quality-of-conclusions",
        "completeness-beyond-agreed-sources",
      ],
    });
    expect((await balance(reviewer.address)) - reviewerBefore).toBe(
      BigInt(r.fees.evaluator.baseUnits),
    );
    // The signed record carries the reviewer's check and mode; its hash is the on-chain reasonHash.
    const [ev] = await s.sql<{ record: any; evaluator: string }[]>`
      SELECT e.record, e.evaluator FROM evaluations e JOIN jobs j ON j.id = e.job_row_id WHERE j.job_id = ${jobId}`;
    expect(ev!.evaluator).toBe(reviewer.address.toLowerCase());
    expect(ev!.record.assuranceModes).toContain("a4-human-review");
    expect(ev!.record.checks.at(-1)).toMatchObject({ id: "review.human", result: "PASS" });
    expect(r.commitments.verdictReasonHash).toBe(ok.body.reasonHash);
  });
});

describe("R-01: an unsupported citation", () => {
  it("is proposed REJECT; the reviewer cannot accept it, rejects it on chain and the worker is not paid", async () => {
    const w = researcher((r) => {
      const c = r.claims.find((x) => x.claimId === "c3")!;
      c.citations[0]!.excerpt = "The new deep-water berth at Quay 7 doubled the port's capacity";
      return r;
    });
    const providerBefore = await balance(s.accounts.providerP.address);
    const { jobId } = await quoteAndFund(researchIntent(), () => w.signPendingQuotes());
    expect((await w.pollOnce()).kind).toBe("submitted");
    const review = await openReview(jobId);
    expect(review.proposal).toEqual({ decision: "REJECT", reasonCode: "UNSUPPORTED_CITATION" });
    expect(review.canAccept).toBe(false);
    const accept = await decide(review.reviewId, { decision: "ACCEPT", note: "Fine by me." });
    expect(accept.status).toBe(400);
    const reject = await decide(review.reviewId, {
      decision: "REJECT",
      note: "Claim c3 quotes text that paragraph 3 does not contain.",
    });
    expect(reject.status, JSON.stringify(reject.body)).toBe(201);
    await settled(jobId, 2);
    expect((await receipt(jobId)).outcome).toMatchObject({
      settlementPath: "REJECTED",
      deliveryVerdict: "REJECT",
      reasonCode: "UNSUPPORTED_CITATION",
    });
    expect(await balance(s.accounts.providerP.address)).toBe(providerBefore);
  });
});

describe("DOC-01: invoice extraction", () => {
  it("an honest Python extraction is accepted; the outcome initiates no payment", async () => {
    const { jobId } = await quoteAndFund(documentIntent(INVOICES.clean, false), () =>
      python("providers/reference-documents/provider.py", st.documents.svHash),
    );
    const round = await python("providers/reference-documents/provider.py", st.documents.svHash);
    expect(round.job, JSON.stringify(round)).toMatchObject({ kind: "delivered", jobId });
    await s.send("providerP", round.job.submit);
    await settled(jobId, 3);
    const r = await receipt(jobId);
    expect(r.outcome).toMatchObject({ settlementPath: "ACCEPTED", deliveryVerdict: "ACCEPT" });
    expect(r.outcome.subjectOutcome).toMatchObject({
      values: { total: "178.49", currency: "EUR", vendorName: "Northwind Synthetic Supplies Ltd" },
      anomalies: [],
      needsReview: [],
      paymentInitiated: false,
      notAssessed: ["authenticity-of-document", "whether-to-pay"],
    });
    // The only beneficiaries are the agreement's parties: nothing goes to the invoice's vendor.
    expect(r.claims.map((c: { role: string }) => c.role).sort()).toEqual([
      "evaluator",
      "platform",
      "provider",
    ]);
  });

  it("a wrong total is rejected on chain by the automated evaluator (WRONG_TOTAL)", async () => {
    const w = extractor((e) => {
      e.fields.total!.value = "187.49";
      return e;
    });
    const providerBefore = await balance(s.accounts.providerP.address);
    const { jobId } = await quoteAndFund(documentIntent(INVOICES.clean, false), () =>
      w.signPendingQuotes(),
    );
    expect((await w.pollOnce()).kind).toBe("submitted");
    await settled(jobId, 2);
    expect((await receipt(jobId)).outcome).toMatchObject({
      settlementPath: "REJECTED",
      deliveryVerdict: "REJECT",
      reasonCode: "WRONG_TOTAL",
    });
    expect(await balance(s.accounts.providerP.address)).toBe(providerBefore);
  });

  it("an altered invoice is escalated: the reviewer accepts the extraction with the anomaly recorded", async () => {
    const w = extractor((e) => e);
    const { jobId } = await quoteAndFund(documentIntent(INVOICES.altered, true), () =>
      w.signPendingQuotes(),
    );
    expect((await w.pollOnce()).kind).toBe("submitted");
    const review = await openReview(jobId);
    expect(review.proposal).toEqual({ decision: "ACCEPT", reasonCode: "DELIVERED" });
    expect(review.proposalRecord.subjectOutcome.needsReview).toContain("ARITHMETIC_MISMATCH");
    const ok = await decide(review.reviewId, {
      decision: "ACCEPT",
      note: "Extraction is faithful and flags the altered total (149.99 + 28.50 is not 978.49). Do not pay this invoice.",
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    await settled(jobId, 3);
    const r = await receipt(jobId);
    expect(r.outcome).toMatchObject({
      settlementPath: "ACCEPTED",
      review: { decision: "ACCEPT", status: "DECIDED" },
    });
    expect(r.outcome.subjectOutcome).toMatchObject({
      values: { total: "978.49" },
      anomalies: ["ARITHMETIC_MISMATCH"],
      paymentInitiated: false,
    });
  });
});

describe("CLI: a reviewed job from the command line (fedora mandate --reviewer, fedora hire --reviewer)", () => {
  const cli = async (args: string[], env: Record<string, string>) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(
      args,
      {
        FEDORA_API_URL: P.baseUrl,
        QDAY_RPC_URL: s.rpcUrl,
        CHAIN_ID: "31337",
        ESCROW_ADDRESS: s.escrow,
        VAULT_FACTORY_ADDRESS: s.factory,
        // The platform evaluator is pinned: only it or a named reviewer may be an approved evaluator.
        EVALUATOR_ADDRESS: s.accounts.evaluator.address,
        ...env,
      },
      { out: (l) => void out.push(l), err: (l) => void err.push(l) },
    );
    return { code, out: out.join("\n"), err: err.join("\n") };
  };

  it("the owner approves the reviewer; the buyer hires with review terms; the reviewer is the evaluator of record", async () => {
    const m = await cli(
      [
        "mandate",
        "--agent",
        s.accounts.agentA.address,
        "--service",
        st.research.svId,
        "--reviewer",
        reviewer.address,
        "--total",
        "1",
        "--per-job",
        "0.7",
        "--deposit",
        "0",
        "--json",
      ],
      { FEDORA_TOKEN: st.ownerToken, FEDORA_WALLET_KEY: s.accounts.ownerA.privateKey },
    );
    expect(m.code, m.err).toBe(0);
    const mandate = JSON.parse(m.out);
    expect(mandate.evaluators).toContain(reviewer.address.toLowerCase());

    const dir = await mkdtemp(path.join(tmpdir(), "fedora-review-cli-"));
    const input = path.join(dir, "question.json");
    await writeFile(input, JSON.stringify(HARBOR_QUESTION));
    const hire = (extra: string[]) =>
      cli(
        [
          "hire",
          "--category",
          "research.report",
          "--capability",
          "research.report",
          "--profile",
          "research-source-v1",
          "--service",
          st.research.svId,
          "--input",
          input,
          "--max",
          "0.7",
          "--mandate",
          mandate.mandateId,
          "--no-wait",
          "--json",
          ...extra,
        ],
        { FEDORA_TOKEN: st.agentToken },
      );
    expect((await hire(["--reviewer", reviewer.address])).code).not.toBe(0); // no rubric
    const q = await hire(["--reviewer", reviewer.address, "--rubric", RUBRIC]);
    expect(q.code, q.err).toBe(0);
    const quote = JSON.parse(q.out);
    expect(quote.agreement.evaluator.toLowerCase()).toBe(reviewer.address.toLowerCase());
    expect(quote.agreement.review).toMatchObject({ rubric: RUBRIC });
  });
});
