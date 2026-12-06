import { randomUUID } from "node:crypto";
import type { Address, Hex } from "viem";

/**
 * Fedora buyer SDK (PRD §15, §21, §22): quotes, jobs and receipts for humans, CI and buyer agents.
 *
 * - Authentication: a bearer token, or a service principal exchanged for short-lived tokens.
 * - Every POST carries an Idempotency-Key. A retry (network error, 5xx, 429, or an error the API marks
 *   `retryable`) reuses the SAME key, so a retried request can never create a second quote or report.
 * - Errors are typed (`FedoraApiError`) with the API's code, request ID and details, and never include
 *   the access token.
 * - The SDK holds no keys that move money. Funding returns a prepared transaction for a wallet or the
 *   scoped signer to send; a transaction hash is reported for tracking and never makes a job funded.
 */

export type ErrorCode =
  | "VALIDATION_FAILED"
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "TARGET_NOT_APPROVED"
  | "BUDGET_EXCEEDED"
  | "NOT_FOUND"
  | "STATE_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "QUOTE_EXPIRED"
  | "DEADLINE_EXPIRED"
  | "NO_ELIGIBLE_SERVICE"
  | "EVIDENCE_MISMATCH"
  | "RATE_LIMITED"
  | "CHAIN_UNAVAILABLE"
  | "INTERNAL_ERROR"
  | "NETWORK_ERROR"
  | "HTTP_ERROR";

export class FedoraApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly requestId: string | null;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;
  constructor(status: number, body: unknown) {
    const b = (body ?? {}) as {
      code?: ErrorCode;
      message?: string;
      requestId?: string;
      retryable?: boolean;
      details?: Record<string, unknown>;
    };
    super(b.message ?? `Fedora API returned ${status}`);
    this.name = "FedoraApiError";
    this.status = status;
    this.code = b.code ?? (status === 0 ? "NETWORK_ERROR" : "HTTP_ERROR");
    this.requestId = b.requestId ?? null;
    this.retryable = b.retryable ?? (status === 0 || status === 429 || status >= 500);
    this.details = b.details;
  }
  /** Policy denial reasons, when the API gave them (e.g. ["PER_JOB_CAP_EXCEEDED"]). */
  get reasons(): string[] {
    const r = this.details?.reasons;
    return Array.isArray(r) ? r.map(String) : [];
  }
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export interface ServiceEntry {
  rank: number;
  serviceVersionId: string;
  serviceId: string;
  version: string;
  serviceVersionHash: Hex;
  provider: { id: string; name: string; firstParty: boolean };
  capability: string;
  evaluationProfile: string;
  dataClassMax: string;
  priceBaseUnits: string;
  payoutAddress: Address;
  maxRuntimeSeconds: number;
  qualification: { id: string; expiresAt: string | null; observed: unknown } | null;
}

export interface Target {
  id: string;
  name: string;
  baseUrl: string;
  revision: string;
  dataClass: string;
  production: false;
  suites: { suiteId: string; suiteHash: string; profile: string }[];
  revoked: boolean;
}

export interface QuoteRequest {
  serviceVersionId: string;
  targetRef: string;
  suiteId: string;
  mandateId: Hex;
  maxTotalBaseUnits: string;
  requiredEvaluation: string;
}

export type QuoteStatus = "PENDING_SIGNATURE" | "SIGNED" | "DECLINED" | "EXPIRED";

export interface Quote {
  quoteId: string;
  status: QuoteStatus;
  serviceVersionId: string;
  targetRef: string;
  jobId: Hex;
  chainId: number;
  token: Address;
  vault: Address;
  mandateId: Hex;
  agreement: Record<string, unknown> & {
    provider: Address;
    evaluator: Address;
    platform: Address;
    price: { worker: string; evaluator: string; platform: string };
    testSuiteHash: string;
    targetRef: string;
  };
  termsHash: Hex;
  signature: Hex | null;
  totals: { provider: string; evaluator: string; platform: string; total: string };
  recipients: { provider: Address; evaluator: Address; platform: Address };
  quoteExpiry: number;
  deliveryDeadline: number;
  reviewDeadline: number;
  gasPayer: string;
  assuranceLimitations: string[];
  qualificationRef: string | null;
}

export interface PreparedTransaction {
  chainId: number;
  to: Address;
  data: Hex;
  value: "0";
  description: string;
}

export interface PreparedJob {
  quoteId: string;
  jobId: Hex;
  allowedSenders: Address[];
  transaction: PreparedTransaction;
  quoteExpiry: number;
}

export type JobStatusName =
  | "FUNDING_PENDING"
  | "FUNDED"
  | "SUBMITTED"
  | "COMPLETED"
  | "REJECTED"
  | "EXPIRED";

export interface JobStatus {
  jobId: Hex;
  quoteId: string;
  status: JobStatusName;
  dispatch: "NOT_DISPATCHED" | "DISPATCHED" | "STOPPED";
  termsHash: Hex;
  evidenceHash: Hex | null;
  deliveryDeadline: number;
  reviewDeadline: number;
  chain: {
    fundedTx: Hex | null;
    fundedBlock: string | null;
    evidenceTx: Hex | null;
    finalTx: Hex | null;
  };
  latestAttempt: { attemptId: string; attemptNo: number; status: string } | null;
  reportedFundingTxs: { txHash: Hex; observation: string }[];
  updatedAt: string;
}

export interface Amount {
  baseUnits: string;
  display: string;
}

export interface ReceiptClaim {
  role: "provider" | "evaluator" | "platform" | "refund" | string;
  beneficiary: Address;
  allocated: Amount;
  transferred: Amount;
  paid: boolean;
  creditTx: Hex | null;
  claimTx: Hex | null;
  explorerUrl: string | null;
}

export interface Receipt {
  type: "fedora.receipt";
  jobId: Hex;
  quoteId: string;
  status: JobStatusName;
  final: boolean;
  chain: {
    chainId: number;
    token: Address;
    tokenSymbol: string;
    decimals: number;
    escrow: Address;
    vault: Address;
    mandateId: Hex;
  };
  commitments: Record<string, string | null>;
  fees: {
    worker: Amount;
    evaluator: Amount;
    platform: Amount;
    total: Amount;
    disclosure: string;
  };
  deadlines: { basis: string; deliveryDeadline: string; reviewDeadline: string };
  outcome: {
    settlementPath: "ACCEPTED" | "REJECTED" | "EXPIRED" | null;
    deliveryVerdict: "ACCEPT" | "REJECT" | null;
    /** v1: a label; v2: the profile's outcome object (or NOT_ASSESSED). */
    subjectOutcome: string | Record<string, unknown>;
    reasonCode: string | null;
    evaluatedAt: string | null;
    inconclusiveEvaluations: number;
    /** v1: the profile id; v2: the exact profile version. */
    profile: string | ProfileRefV2;
    evaluator: Address;
    meaning: string;
  };
  transactions: {
    funding: { txHash: Hex; explorerUrl: string | null } | null;
    evidence: { txHash: Hex; explorerUrl: string | null } | null;
    settlement: { txHash: Hex; explorerUrl: string | null } | null;
  };
  claims: ReceiptClaim[];
  evidence: {
    availability: "NOT_SUBMITTED" | "UNAVAILABLE" | "PARTIALLY_DELETED" | "AVAILABLE";
    access: string;
    files: { name: string; sha256: string; bytes: number; available: boolean }[];
    providerClaimedTiming: { startedAt: string | null; endedAt: string | null } | null;
  };
  limitations: string[];
}

export interface Mandate {
  id: string;
  mandateId: Hex;
  status: string;
  vault: Address;
  [k: string]: unknown;
}

export interface CategoryEntry {
  categoryId: string;
  displayName: string;
  status: string;
  hireable: boolean;
  capabilities: { capabilityId: string; description?: string }[];
  hireableServiceVersions: number;
}

/** A v2 intent (urn:fedora:schema:intent:2). */
export interface IntentV2 {
  type: "fedora.intent";
  schemaVersion: "2.0";
  categoryId?: string;
  requiredCapabilities: string[];
  requiredProfileId?: string;
  requiredAssuranceModes?: string[];
  serviceVersionId?: string;
  input: Record<string, unknown>;
  acceptance?: Record<string, unknown>;
  dataClass: "public" | "internal" | "confidential" | "restricted";
  maxTotalBaseUnits: string;
  maxDurationSeconds: number;
  mandateId: Hex;
  selectionPreference?: "price" | "reliability" | "latency";
  /** Human review (ADR-012): the reviewer's wallet becomes the evaluator of record. */
  review?: { reviewer: Address; rubric: string };
}

export interface ProfileRefV2 {
  id: string;
  version: string;
  hash: Hex;
}

export interface NormalizedIntent {
  categoryId: string;
  capabilities: string[];
  dataClass: string;
  rankedBy: string;
  notes: string[];
  eligible: {
    serviceVersionId: string;
    version: string;
    provider: { id: string; name: string; firstParty: boolean };
    profile: ProfileRefV2;
    assuranceModes: string[];
    runtimeTier: string;
    riskTier: string;
    priceBaseUnits: string;
    totalBaseUnits: string;
  }[];
  excluded: { serviceVersionId: string; reasons: string[] }[];
}

export interface QuoteV2 {
  quoteId: string;
  schemaVersion: "2.0";
  status: QuoteStatus;
  serviceVersionId: string;
  jobId: Hex;
  categoryId: string;
  capability: string;
  profile: ProfileRefV2;
  agreement: Record<string, unknown>;
  termsHash: Hex;
  typedData: Record<string, unknown>;
  signature: Hex | null;
  totals: { provider: string; evaluator: string; platform: string; total: string };
  quoteExpiry: number;
  deliveryDeadline: number;
  reviewDeadline: number;
  assuranceLimitations: string[];
  createdAt: string;
}

export interface BuyerClientOptions {
  apiUrl: string;
  /** A bearer token (wallet session or service token) ... */
  token?: string;
  /** ... or a service principal, exchanged for short-lived tokens and refreshed automatically. */
  principalId?: string;
  clientSecret?: string;
  /** Attempts per logical call (default 4). */
  maxAttempts?: number;
  fetch?: typeof fetch;
}

export interface CallOptions {
  /** Reuse a key to make a later call a replay of an earlier one (e.g. after a crash). */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error("aborted"));
      },
      { once: true },
    );
  });

export function createBuyerClient(opts: BuyerClientOptions) {
  if (!opts.token && !(opts.principalId && opts.clientSecret)) {
    throw new Error("give either token or principalId + clientSecret");
  }
  const root = opts.apiUrl.replace(/\/$/, "");
  const base = `${root}/v1`;
  const doFetch = opts.fetch ?? fetch;
  const maxAttempts = opts.maxAttempts ?? 4;
  let cached: { value: string; expiresAt: number } | null = opts.token
    ? { value: opts.token, expiresAt: Number.POSITIVE_INFINITY }
    : null;

  async function accessToken(): Promise<string> {
    if (cached && cached.expiresAt - 30_000 > Date.now()) return cached.value;
    const r = await doFetch(`${base}/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
      body: JSON.stringify({ principalId: opts.principalId, clientSecret: opts.clientSecret }),
    });
    const body = (await r.json().catch(() => null)) as {
      token?: string;
      expiresAt?: string;
    } | null;
    if (r.status !== 201 || !body?.token) throw new FedoraApiError(r.status, body);
    cached = {
      value: body.token,
      expiresAt: Date.parse(body.expiresAt ?? "") || Date.now() + 60_000,
    };
    return cached.value;
  }

  /** One logical call. Retries keep the same Idempotency-Key. */
  async function call<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    o: CallOptions & { query?: Record<string, string | number | boolean | undefined> } = {},
  ): Promise<T> {
    const key = o.idempotencyKey ?? randomUUID();
    const qs = o.query
      ? Object.entries(o.query)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
          .join("&")
      : "";
    // Paths are relative to /v1 unless they name another version ("/v2/...").
    const url = `${path.startsWith("/v2/") ? root : base}${path}${qs ? `?${qs}` : ""}`;
    for (let attempt = 1; ; attempt++) {
      let status = 0;
      let parsed: unknown = null;
      try {
        const r = await doFetch(url, {
          method,
          headers: {
            authorization: `Bearer ${await accessToken()}`,
            ...(method === "POST"
              ? { "idempotency-key": key, "content-type": "application/json" }
              : {}),
          },
          ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
          ...(o.signal ? { signal: o.signal } : {}),
        });
        status = r.status;
        const text = await r.text();
        parsed = text ? JSON.parse(text) : null;
        if (status === 401 && !opts.token && attempt === 1) {
          cached = null; // token revoked or expired early: exchange once more
          continue;
        }
        if (status < 400) return parsed as T;
      } catch (e) {
        if (o.signal?.aborted) throw e;
        if (status !== 0) parsed = null; // unparseable body
      }
      const err = new FedoraApiError(status, parsed);
      if (!err.retryable || attempt >= maxAttempts) throw err;
      await sleep(Math.random() * Math.min(4_000, 250 * 2 ** attempt), o.signal);
    }
  }

  async function poll<T>(
    read: () => Promise<T>,
    done: (v: T) => boolean,
    o: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal; what: string },
  ): Promise<T> {
    const end = Date.now() + (o.timeoutMs ?? 120_000);
    for (;;) {
      const v = await read();
      if (done(v)) return v;
      if (Date.now() >= end) throw new Error(`timed out waiting for ${o.what}`);
      await sleep(o.intervalMs ?? 1_000, o.signal);
    }
  }

  return {
    /** Eligible service versions, filtered then ranked by the API (PRD §10). */
    discoverServices: (
      q: {
        capability?: string;
        profile?: string;
        dataClass?: string;
        limit?: number;
        cursor?: string;
      } = {},
    ) =>
      call<Page<ServiceEntry> & { ranking: string }>("GET", "/services", undefined, { query: q }),

    listTargets: (q: { includeRevoked?: boolean; limit?: number; cursor?: string } = {}) =>
      call<Page<Target>>("GET", "/targets", undefined, { query: q }),
    getTarget: (id: string) => call<Target>("GET", `/targets/${encodeURIComponent(id)}`),
    getMandate: (id: string) => call<Mandate>("GET", `/mandates/${encodeURIComponent(id)}`),

    requestQuote: (req: QuoteRequest, o: CallOptions = {}) =>
      call<Quote>("POST", "/quotes", req, o),
    getQuote: (quoteId: string) => call<Quote>("GET", `/quotes/${encodeURIComponent(quoteId)}`),
    /** Waits for the provider's signature. Throws if the quote is declined or expires first. */
    async waitForSignedQuote(
      quoteId: string,
      o: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
    ): Promise<Quote> {
      const q = await poll(
        () => this.getQuote(quoteId),
        (v) => v.status !== "PENDING_SIGNATURE",
        { ...o, what: `quote ${quoteId} signature` },
      );
      if (q.status !== "SIGNED") {
        throw new FedoraApiError(409, {
          code: q.status === "EXPIRED" ? "QUOTE_EXPIRED" : "STATE_CONFLICT",
          message: `quote is ${q.status}`,
          retryable: false,
        });
      }
      return q;
    },

    prepareJob: (quoteId: string, mandateId: Hex, o: CallOptions = {}) =>
      call<PreparedJob>("POST", "/jobs/prepare", { quoteId, mandateId }, o),
    /** Reports a fundJob transaction hash for tracking (202). It never makes the job funded. */
    reportFunding: (jobId: Hex, txHash: Hex, o: CallOptions = {}) =>
      call<{ jobId: Hex; status: JobStatusName }>("POST", `/jobs/${jobId}/fund`, { txHash }, o),

    getJob: (jobId: Hex) => call<JobStatus>("GET", `/jobs/${jobId}`),
    listJobs: (q: { status?: JobStatusName; limit?: number; cursor?: string } = {}) =>
      call<Page<JobStatus>>("GET", "/jobs", undefined, { query: q }),
    waitForJob(
      jobId: Hex,
      done: (j: JobStatus) => boolean,
      o: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
    ) {
      return poll(() => this.getJob(jobId), done, { ...o, what: `job ${jobId}` });
    },
    /** The commercial receipt. GET never triggers payment. */
    getReceipt: (jobId: Hex) => call<Receipt>("GET", `/jobs/${jobId}/receipt`),
    listArtifacts: (jobId: Hex) =>
      call<{
        jobId: Hex;
        evidenceHash: Hex | null;
        files: {
          name: string;
          sha256: string;
          bytes: number;
          mediaType: string;
          attemptId: string;
          available: boolean;
        }[];
      }>("GET", `/jobs/${jobId}/artifacts`),
    /** A short-lived, audited download link for one evidence file. */
    artifactUrl: (jobId: Hex, name: string) =>
      call<{ url: string; expiresAt: string }>(
        "GET",
        `/jobs/${jobId}/artifacts/${encodeURIComponent(name)}/url`,
      ),
    async downloadArtifact(jobId: Hex, name: string): Promise<Uint8Array> {
      const { url } = await this.artifactUrl(jobId, name);
      const r = await doFetch(url);
      if (r.status !== 200) throw new FedoraApiError(r.status, await r.json().catch(() => null));
      return new Uint8Array(await r.arrayBuffer());
    },

    /**
     * v2 (any category; PRD v2 §9–§11). Intents are normalized deterministically by the API; a quote
     * pins the exact profile version. Funding, jobs and receipts are the same money path as v1.
     */
    v2: {
      categories: (q: { status?: string; hireable?: boolean } = {}) =>
        call<{ data: CategoryEntry[] }>("GET", "/v2/categories", undefined, { query: q }),
      normalizeIntent: (intent: IntentV2) =>
        call<NormalizedIntent>("POST", "/v2/intents/normalize", intent),
      requestQuote: (intent: IntentV2, o: CallOptions = {}) =>
        call<QuoteV2>("POST", "/v2/quotes", intent, o),
      getQuote: (quoteId: string) =>
        call<QuoteV2>("GET", `/v2/quotes/${encodeURIComponent(quoteId)}`),
      async waitForSignedQuote(
        quoteId: string,
        o: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
      ): Promise<QuoteV2> {
        const q = await poll(
          () => this.getQuote(quoteId),
          (v) => v.status !== "PENDING_SIGNATURE",
          { ...o, what: `quote ${quoteId} signature` },
        );
        if (q.status !== "SIGNED") {
          throw new FedoraApiError(409, {
            code: q.status === "EXPIRED" ? "QUOTE_EXPIRED" : "STATE_CONFLICT",
            message: `quote is ${q.status}`,
            retryable: false,
          });
        }
        return q;
      },
      prepareJob: (quoteId: string, mandateId: Hex, o: CallOptions = {}) =>
        call<PreparedJob>("POST", "/v2/jobs/prepare", { quoteId, mandateId }, o),
      reportFunding: (jobId: Hex, txHash: Hex, o: CallOptions = {}) =>
        call<{ jobId: Hex; status: JobStatusName }>(
          "POST",
          `/v2/jobs/${jobId}/fund`,
          { txHash },
          o,
        ),
      getJob: (jobId: Hex) => call<JobStatus>("GET", `/v2/jobs/${jobId}`),
      waitForJob(
        jobId: Hex,
        done: (j: JobStatus) => boolean,
        o: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
      ) {
        return poll(() => this.getJob(jobId), done, { ...o, what: `job ${jobId}` });
      },
      getReceipt: (jobId: Hex) => call<Receipt>("GET", `/v2/jobs/${jobId}/receipt`),
    },

    /** Escape hatch for routes this SDK does not wrap yet. */
    call,
  };
}

export type BuyerClient = ReturnType<typeof createBuyerClient>;
