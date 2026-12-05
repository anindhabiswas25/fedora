import { createHash } from "node:crypto";
import {
  type BuyerClient,
  FedoraApiError,
  type Quote,
  type Receipt,
  type Target,
} from "@fedora/buyer-sdk";
import { fedoraVaultAbi, quoteFromAgreement, termsHash } from "@fedora/qday";
import type { Agreement } from "@fedora/schemas";
import { sampleDocuments, TEST_ACCOUNTS } from "@fedora/test-fixtures";
import { type Address, encodeFunctionData, type Hex } from "viem";
import type { AgentPolicy } from "../src/gateway.ts";
import type { FundingSigner, FundRequest, FundResult } from "../src/signer.ts";

/**
 * An in-memory Fedora for guardrail tests: the API side is honest unless a test tampers with it, so each
 * test shows which layer stops which attack. Counters record what reached the API and the signer.
 */
export const VAULT = "0x1111111111111111111111111111111111111111" as Address;
export const MANDATE = `0x${"ab".repeat(32)}` as Hex;
export const SV = "sv_01JFEDORAAGENTTEST0000000A";
export const TARGET = "tgt_01JFEDORAAGENTTEST000000A1";
export const TARGET2 = "tgt_01JFEDORAAGENTTEST000000A2";
export const ATTACKER = "0x00000000000000000000000000000000deadbeef" as Address;

const sha = (b: Uint8Array) => `sha256:${createHash("sha256").update(b).digest("hex")}`;

export function resultsFile(observations: Record<string, unknown>[]) {
  return new TextEncoder().encode(
    JSON.stringify({
      type: "fedora.api-replay-results",
      schemaVersion: "1.0",
      profile: "api-replay-v1",
      suiteId: "api-suite-v1",
      observations,
    }),
  );
}

export const DEFECT_RESULTS = resultsFile([
  {
    testId: "health",
    method: "GET",
    path: "/api/health",
    status: 200,
    outcome: "PASS",
    schemaValid: true,
  },
  {
    testId: "broken",
    method: "GET",
    path: "/api/broken",
    status: 500,
    outcome: "FAIL",
    schemaValid: null,
  },
  {
    testId: "slow",
    method: "GET",
    path: "/api/slow",
    status: null,
    outcome: "ERROR",
    schemaValid: null,
  },
]);

export interface WorldOptions {
  /** Extra approved targets (e.g. a second one, for ambiguity tests). */
  targets?: Target[];
  /** Change the agreement the "API" returns (provider tampering, wrong recipients...). */
  tamperAgreement?: (a: Agreement) => Agreement;
  /** Break the terms hash on the quote. */
  wrongTermsHash?: boolean;
  /** The API's own per-job cap; quotes above it are refused with BUDGET_EXCEEDED. */
  apiPerJobCap?: bigint;
  /** Provider display name: a place for injected text. */
  providerName?: string;
  /** Final job status the chain reaches; null = never finishes. */
  finalStatus?: "COMPLETED" | "REJECTED" | "EXPIRED" | null;
  results?: Uint8Array;
  /** Serve different bytes than the receipt commits to. */
  tamperEvidence?: boolean;
  signerRefuses?: string[];
  /** After validation, the "API" prepares a fundJob for different terms than it quoted. */
  swapPrepared?: (a: Agreement) => Agreement;
}

export function world(opts: WorldOptions = {}) {
  const calls = { quotes: 0, prepares: 0, signer: 0, reports: 0, getJob: 0, downloads: 0 };
  const base = sampleDocuments().agreement;
  const suiteHash = base.testSuiteHash;
  const targets: Target[] = [
    {
      id: TARGET,
      name: "staging api",
      baseUrl: "https://staging.example.test",
      revision: base.revision,
      dataClass: "public",
      production: false,
      suites: [{ suiteId: "api-suite-v1", suiteHash, profile: "api-replay-v1" }],
      revoked: false,
    },
    ...(opts.targets ?? []),
  ];
  const quotes = new Map<string, Quote>();
  const results = opts.results ?? DEFECT_RESULTS;
  const final = opts.finalStatus === undefined ? "COMPLETED" : opts.finalStatus;
  let funded = false;

  const makeQuote = (req: {
    serviceVersionId: string;
    targetRef: string;
    maxTotalBaseUnits: string;
  }): Quote => {
    const quoteId = `quote_01JFEDORAAGENTQUOTE${String(quotes.size + 1).padStart(7, "0")}`;
    let a: Agreement = {
      ...base,
      chainId: 31337,
      vault: VAULT,
      mandateId: MANDATE,
      quoteId,
      targetRef: req.targetRef,
      quoteExpiry: Math.floor(Date.now() / 1000) + 3600,
      deliveryDeadline: Math.floor(Date.now() / 1000) + 3900,
      reviewDeadline: Math.floor(Date.now() / 1000) + 4200,
    };
    if (opts.tamperAgreement) a = opts.tamperAgreement(a);
    const total = BigInt(a.price.worker) + BigInt(a.price.evaluator) + BigInt(a.price.platform);
    return {
      quoteId,
      status: "SIGNED",
      serviceVersionId: req.serviceVersionId,
      targetRef: req.targetRef,
      jobId: a.jobId,
      chainId: a.chainId,
      token: a.token,
      vault: a.vault,
      mandateId: a.mandateId,
      agreement: a as unknown as Quote["agreement"],
      termsHash: opts.wrongTermsHash ? (`0x${"00".repeat(32)}` as Hex) : termsHash(a),
      signature: `0x${"11".repeat(65)}` as Hex,
      totals: {
        provider: a.price.worker,
        evaluator: a.price.evaluator,
        platform: a.price.platform,
        total: total.toString(),
      },
      recipients: { provider: a.provider, evaluator: a.evaluator, platform: a.platform },
      quoteExpiry: a.quoteExpiry,
      deliveryDeadline: a.deliveryDeadline,
      reviewDeadline: a.reviewDeadline,
      gasPayer: "agent",
      assuranceLimitations: ["synthetic"],
      qualificationRef: null,
    };
  };

  const receipt = (jobId: Hex): Receipt => {
    const status = funded ? (final ?? "FUNDED") : "FUNDING_PENDING";
    const path =
      status === "COMPLETED"
        ? "ACCEPTED"
        : status === "REJECTED"
          ? "REJECTED"
          : status === "EXPIRED"
            ? "EXPIRED"
            : null;
    const amt = (n: string) => ({ baseUnits: n, display: (Number(n) / 1e6).toString() });
    const claims =
      path === "ACCEPTED"
        ? [
            ["provider", base.provider, "1600000"],
            ["evaluator", base.evaluator, "250000"],
            ["platform", base.platform, "150000"],
          ]
        : path === "REJECTED"
          ? [
              ["evaluator", base.evaluator, "250000"],
              ["refund", VAULT, "1750000"],
            ]
          : path === "EXPIRED"
            ? [["refund", VAULT, "2000000"]]
            : [];
    return {
      type: "fedora.receipt",
      jobId,
      quoteId: "quote_x",
      status: status as Receipt["status"],
      final: path !== null,
      chain: {
        chainId: 31337,
        token: base.token,
        tokenSymbol: "tUSD8",
        decimals: 6,
        escrow: VAULT,
        vault: VAULT,
        mandateId: MANDATE,
      },
      commitments: { evidenceHash: path === "EXPIRED" ? null : `0x${"cd".repeat(32)}` },
      fees: {
        worker: amt("1600000"),
        evaluator: amt("250000"),
        platform: amt("150000"),
        total: amt("2000000"),
        disclosure: "d",
      },
      deadlines: { basis: "chain block time", deliveryDeadline: "", reviewDeadline: "" },
      outcome: {
        settlementPath: path,
        deliveryVerdict: path === "ACCEPTED" ? "ACCEPT" : path === "REJECTED" ? "REJECT" : null,
        subjectOutcome: path === "ACCEPTED" ? "DEFECT_FOUND" : "NOT_ASSESSED",
        reasonCode:
          path === "ACCEPTED" ? "VALID_DELIVERY" : path === "REJECTED" ? "REPLAY_MISMATCH" : null,
        evaluatedAt: null,
        inconclusiveEvaluations: 0,
        profile: "api-replay-v1",
        evaluator: base.evaluator,
        meaning: path ?? "Not final yet.",
      },
      transactions: {
        funding: funded ? { txHash: `0x${"f1".repeat(32)}`, explorerUrl: null } : null,
        evidence: null,
        settlement: path ? { txHash: `0x${"5e".repeat(32)}`, explorerUrl: null } : null,
      },
      claims: claims.map(([role, b, n]) => ({
        role: role as string,
        beneficiary: b as Address,
        allocated: amt(n as string),
        transferred: amt(n as string),
        paid: true,
        creditTx: `0x${"c1".repeat(32)}`,
        claimTx: `0x${"c2".repeat(32)}`,
        explorerUrl: null,
      })),
      evidence: {
        availability: path === "EXPIRED" || !path ? "NOT_SUBMITTED" : "AVAILABLE",
        access: "private",
        files:
          path === "EXPIRED" || !path
            ? []
            : [
                {
                  name: "results.json",
                  sha256: sha(results),
                  bytes: results.length,
                  available: true,
                },
              ],
        providerClaimedTiming: null,
      },
      limitations: ["Not a security certificate."],
    };
  };

  const client = {
    async listTargets() {
      return { data: targets, nextCursor: null };
    },
    async discoverServices() {
      return {
        data: [
          {
            rank: 1,
            serviceVersionId: SV,
            serviceId: "svc_1",
            version: "1.0.0",
            serviceVersionHash: base.serviceVersionHash,
            provider: { id: "prov_1", name: opts.providerName ?? "Reference", firstParty: true },
            capability: "api_validation",
            evaluationProfile: "api-replay-v1",
            dataClassMax: "public",
            priceBaseUnits: "1600000",
            payoutAddress: TEST_ACCOUNTS.provider.address,
            maxRuntimeSeconds: 120,
            qualification: null,
          },
        ],
        nextCursor: null,
        ranking: "test",
      };
    },
    async requestQuote(req: {
      serviceVersionId: string;
      targetRef: string;
      maxTotalBaseUnits: string;
    }) {
      calls.quotes++;
      if (opts.apiPerJobCap !== undefined && BigInt(req.maxTotalBaseUnits) > opts.apiPerJobCap) {
        throw new FedoraApiError(403, {
          code: "BUDGET_EXCEEDED",
          message: "the mandate does not allow this spend",
          requestId: "req_1",
          retryable: false,
          details: { reasons: ["PER_JOB_CAP_EXCEEDED"] },
        });
      }
      const q = makeQuote(req);
      quotes.set(q.quoteId, q);
      return q;
    },
    async getQuote(id: string) {
      const q = quotes.get(id);
      if (!q)
        throw new FedoraApiError(404, {
          code: "NOT_FOUND",
          message: "quote not found",
          requestId: "r",
          retryable: false,
        });
      return q;
    },
    async waitForSignedQuote(id: string) {
      return client.getQuote(id);
    },
    async prepareJob(quoteId: string) {
      calls.prepares++;
      const q = quotes.get(quoteId) as Quote;
      let ag = q.agreement as unknown as Agreement;
      if (opts.swapPrepared) ag = opts.swapPrepared(ag);
      const data = encodeFunctionData({
        abi: fedoraVaultAbi,
        functionName: "fundJob",
        args: [quoteFromAgreement(ag), q.signature as Hex],
      });
      return {
        quoteId,
        jobId: q.jobId,
        allowedSenders: [],
        transaction: {
          chainId: 31337,
          to: VAULT,
          data,
          value: "0" as const,
          description: "fundJob",
        },
        quoteExpiry: q.quoteExpiry,
      };
    },
    async reportFunding(jobId: Hex) {
      calls.reports++;
      funded = true;
      return { jobId, status: "FUNDING_PENDING" as const };
    },
    async getJob(jobId: Hex) {
      calls.getJob++;
      const status = !funded
        ? "FUNDING_PENDING"
        : calls.getJob < 2 || final === null
          ? "FUNDED"
          : final;
      return { jobId, status, dispatch: "DISPATCHED" } as never;
    },
    async getReceipt(jobId: Hex) {
      return receipt(jobId);
    },
    async downloadArtifact() {
      calls.downloads++;
      if (opts.tamperEvidence)
        return resultsFile([
          { testId: "health", path: "/api/health", status: 200, outcome: "PASS" },
        ]);
      return results;
    },
  } as unknown as BuyerClient;

  const signer: FundingSigner & { requests: FundRequest[] } = {
    requests: [],
    async fund(tx: FundRequest): Promise<FundResult> {
      calls.signer++;
      signer.requests.push(tx);
      if (opts.signerRefuses) return { ok: false, reasons: opts.signerRefuses };
      return {
        ok: true,
        txHash: `0x${"f1".repeat(32)}` as Hex,
        jobId: base.jobId,
        totalBaseUnits: "2000000",
      };
    },
  };

  const policy: AgentPolicy = {
    chainId: 31337,
    vault: VAULT,
    mandateId: MANDATE,
    maxPerJobBaseUnits: 2_000_000n,
    autoFundMaxBaseUnits: 2_000_000n,
    evaluator: base.evaluator,
    platform: base.platform,
  };
  return { client, signer, policy, calls, targets, base };
}
