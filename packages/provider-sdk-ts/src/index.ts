import { randomUUID } from "node:crypto";
import { canonicalize, type Hex32, randomSalt, sha256Label } from "@fedora/domain";
import {
  deliveryTypedData,
  evidenceHash,
  jobEscrowAbi,
  quoteFromAgreement,
  quoteTypedData,
  termsHash,
} from "@fedora/qday";
import {
  type Agreement,
  type AgreementV2,
  type AnyAgreement,
  type EvidenceManifest,
  type EvidenceManifestV2,
  evidenceSemanticIssues,
  evidenceV2SemanticIssues,
  type Payload,
  validate,
} from "@fedora/schemas";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  defineChain,
  type Hex,
  http,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * Fedora provider SDK (PRD §15, §16, §17). Outbound polling: the provider's process asks Fedora for work;
 * Fedora never calls the provider and never sees its signing key.
 *
 * One job, end to end:
 *   1 lease        POST /provider/jobs/lease → agreement, target, job-scoped lease token
 *   2 verify       recompute termsHash; read JobEscrow.getJob ITSELF: FUNDED, our address, the agreed
 *                  terms, fee and deadline. Anything else → refuse, never run.
 *   3 ack          POST /provider/jobs/{id}/ack (also extends the lease while working)
 *   4 run          the handler, bounded by the runtime limit and the delivery deadline
 *   5 upload       declare files → presigned PUT of the exact bytes
 *   6 manifest     canonical evidence manifest with a fresh commitment salt;
 *                  evidenceHash = keccak256(UTF8(JCS(manifest)))
 *   7 deliver      POST /provider/jobs/{id}/delivery with an EIP-712 Delivery signature
 *   8 submit       JobEscrow.submit(jobId, evidenceHash) from the provider address (pays gas)
 *   then           status() and claim() track settlement and pull the payout.
 *
 * Quoting (optional, `quotes`): signPendingQuotes() signs the EIP-712 Quote for each quote waiting on this
 * provider, but only for a service version and worker price the provider configured itself, its own
 * address, its own chain, an unexpired agreement and a terms hash it recomputed. The typed data is built
 * here from the agreement; the API's copy is never signed. Anything else is declined with its reasons.
 *
 * v2 jobs (any category, `apiVersion: "2.0"`): the same steps on the /v2 provider routes. The handler gets
 * the v2 agreement (category, capability, exact profile version, input, acceptance) and returns the files
 * and the profile's evidence summary; the SDK builds the v2 manifest, binding the profile version and the
 * input hash. One provider process serves one schema version.
 *
 * Qualification trials: pollTrialOnce() runs the platform's gold-case trials through the SAME handler as
 * paid work. A trial is unfunded: it is not checked or submitted on chain; the evidence goes inline with a
 * Delivery signature, and the platform's evaluator replays it to measure this worker for its passport.
 */
export interface ArtifactFile {
  bytes: Uint8Array;
  mediaType: "application/json" | "text/plain";
}

export interface JobContext {
  jobId: Hex;
  attemptId: string;
  agreement: Agreement;
  target: { baseUrl: string | null; revision: string | null };
  /** Unix seconds: the on-chain delivery deadline. */
  deliveryDeadline: number;
  /** Aborted when the runtime limit is reached. */
  signal: AbortSignal;
}

export type HandlerResult =
  | {
      files: Record<string, ArtifactFile>;
      summary: EvidenceManifest["summary"];
      startedAt: string;
      endedAt: string;
    }
  | { refuse: string[] };

export type JobHandler = (job: JobContext) => Promise<HandlerResult>;

/** A v2 job: any category. `agreement.input` is what the buyer asked for, validated by the profile. */
export interface JobContextV2 extends Omit<JobContext, "agreement"> {
  agreement: AgreementV2;
}

export type HandlerResultV2 =
  | {
      files: Record<string, ArtifactFile>;
      /** The profile's evidence summary (its `evidence` schema). */
      summary: Payload;
      startedAt: string;
      endedAt: string;
      /** The file holding the primary output, if the profile has one; committed as outputHash. */
      outputFile?: string;
      /** Self-declared runtime, e.g. "my-runner/1.2.0". Recorded as a claim, not verified. */
      runtimeDeclared?: string | null;
    }
  | { refuse: string[] };

export type JobHandlerV2 = (job: JobContextV2) => Promise<HandlerResultV2>;

interface ProviderOptionsBase {
  apiUrl: string;
  /** Service principal of the provider org with the `provider:jobs` scope. */
  principalId: string;
  clientSecret: string;
  /** The payout/signing key named in the manifest. Stays in this process. */
  privateKey: Hex;
  rpcUrl: string;
  /**
   * The chain and JobEscrow this provider works with, from the provider's own configuration. Leases
   * that name anything else are refused, and every chain read, signature and transaction uses these
   * values, never the ones the API sends: the funding check must not trust the API it is checking.
   */
  chainId: number;
  escrow: Address;
  /**
   * Terms this provider signs quotes for: service version hash → worker price in base units. Omit to
   * leave quoting to another process. The principal then also needs the `provider:quotes:sign` scope.
   */
  quotes?: { serviceVersions: Record<string, string> };
  /** Hard runtime limit for the handler (PRD §10: 120 s). */
  runtimeLimitMs?: number;
  /** Seconds kept free before the delivery deadline for upload and the submit transaction. */
  submitMarginSeconds?: number;
  pollIntervalMs?: number;
  fetch?: typeof fetch;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

/** v1 jobs (api-replay-v1 on /v1), unchanged. */
export interface ProviderOptionsV1 extends ProviderOptionsBase {
  apiVersion?: "1.0";
  handler: JobHandler;
}

/** v2 jobs of any category on /v2. */
export interface ProviderOptionsV2 extends ProviderOptionsBase {
  apiVersion: "2.0";
  handler: JobHandlerV2;
}

export type ProviderOptions = ProviderOptionsV1 | ProviderOptionsV2;

export type PollOutcome =
  | { kind: "idle" }
  | { kind: "submitted"; jobId: Hex; attemptId: string; evidenceHash: Hex; txHash: Hex }
  | { kind: "refused"; jobId: Hex; attemptId: string; reasons: string[] }
  | { kind: "failed"; jobId: Hex; attemptId: string; error: string };

export type TrialOutcome =
  | { kind: "idle" }
  | { kind: "delivered"; trialId: string; evidenceHash: Hex }
  | { kind: "refused"; trialId: string; reasons: string[] }
  | { kind: "failed"; trialId: string; error: string };

interface TrialLease {
  trialId: string;
  qualificationId: string;
  attemptId: string;
  leaseToken: string;
  deliveryDeadline: number;
  termsHash: Hex;
  agreement: Agreement;
  target: { baseUrl: string | null; revision: string | null };
  chain: { chainId: number; escrow: Address };
}

export interface QuoteOutcome {
  signed: string[];
  declined: { quoteId: string; reasons: string[] }[];
}

interface PendingQuote {
  quoteId: string;
  termsHash: Hex;
  agreement: AnyAgreement;
}

interface Lease {
  jobId: Hex;
  attemptId: string;
  attemptNo: number;
  leaseToken: string;
  leaseExpiresAt: string;
  deliveryDeadline: number;
  termsHash: Hex;
  agreement: AnyAgreement;
  target: { baseUrl: string | null; revision: string | null };
  chain: { chainId: number; escrow: Address };
}

export class FedoraApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    const code = (body as { code?: string } | null)?.code ?? "HTTP_ERROR";
    super(`Fedora API ${status} ${code}`);
    this.name = "FedoraApiError";
    this.status = status;
    this.body = body;
  }
}

const STATUS = ["NONE", "FUNDED", "SUBMITTED", "COMPLETED", "REJECTED", "EXPIRED"] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Builds the canonical evidence manifest (PRD §17) for a handler result. */
export function buildManifest(input: {
  agreement: Agreement;
  attemptId: string;
  files: Record<string, ArtifactFile>;
  summary: EvidenceManifest["summary"];
  startedAt: string;
  endedAt: string;
  commitmentSalt?: Hex32;
}): EvidenceManifest {
  const a = input.agreement;
  const manifest: EvidenceManifest = {
    type: "fedora.evidence-manifest",
    schemaVersion: "1.0",
    jobId: a.jobId,
    termsHash: termsHash(a),
    serviceVersionHash: a.serviceVersionHash,
    attemptId: input.attemptId,
    suiteHash: a.testSuiteHash,
    revision: a.revision,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    files: Object.entries(input.files)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([name, f]) => ({
        name,
        sha256: sha256Label(f.bytes),
        bytes: f.bytes.length,
        mediaType: f.mediaType,
      })),
    summary: input.summary,
    commitmentSalt: input.commitmentSalt ?? randomSalt(),
  };
  const v = validate("evidence-manifest", manifest);
  if (!v.ok) throw new Error(`manifest does not match the schema: ${JSON.stringify(v.issues)}`);
  const semantic = evidenceSemanticIssues(manifest);
  if (semantic.length > 0) throw new Error(`manifest is inconsistent: ${JSON.stringify(semantic)}`);
  return manifest;
}

/** Builds the canonical v2 evidence manifest (PRD v2 §10) for a v2 handler result. */
export function buildManifestV2(input: {
  agreement: AgreementV2;
  attemptId: string;
  files: Record<string, ArtifactFile>;
  summary: Payload;
  startedAt: string;
  endedAt: string;
  outputFile?: string;
  runtimeDeclared?: string | null;
  commitmentSalt?: Hex32;
}): EvidenceManifestV2 {
  const a = input.agreement;
  const output = input.outputFile ? input.files[input.outputFile] : undefined;
  if (input.outputFile && !output)
    throw new Error(`outputFile ${input.outputFile} is not among the files`);
  const manifest: EvidenceManifestV2 = {
    type: "fedora.evidence-manifest",
    schemaVersion: "2.0",
    jobId: a.jobId,
    termsHash: termsHash(a) as Hex32,
    serviceVersionHash: a.serviceVersionHash,
    profile: a.profile,
    attemptId: input.attemptId,
    inputHash: sha256Label(canonicalize(a.input)),
    ...(output ? { outputHash: sha256Label(output.bytes) } : {}),
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    ...(input.runtimeDeclared !== undefined ? { runtimeDeclared: input.runtimeDeclared } : {}),
    files: Object.entries(input.files)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([name, f]) => ({
        name,
        sha256: sha256Label(f.bytes),
        bytes: f.bytes.length,
        mediaType: f.mediaType,
      })),
    summary: input.summary,
    commitmentSalt: input.commitmentSalt ?? randomSalt(),
  };
  const v = validate("v2/evidence-manifest", manifest);
  if (!v.ok) throw new Error(`manifest does not match the schema: ${JSON.stringify(v.issues)}`);
  const semantic = evidenceV2SemanticIssues(manifest);
  if (semantic.length > 0) throw new Error(`manifest is inconsistent: ${JSON.stringify(semantic)}`);
  return manifest;
}

export function createProvider(opts: ProviderOptions) {
  const version = opts.apiVersion ?? "1.0";
  const prefix = version === "2.0" ? "/v2" : "/v1";
  const doFetch = opts.fetch ?? fetch;
  const account = privateKeyToAccount(opts.privateKey);
  const base = opts.apiUrl.replace(/\/$/, "");
  const log = opts.log ?? (() => {});
  const runtimeLimit = opts.runtimeLimitMs ?? 120_000;
  const margin = opts.submitMarginSeconds ?? 20;
  let token: { value: string; expiresAt: number } | null = null;
  let client: PublicClient | null = null;
  let running = false;

  const escrow = opts.escrow;
  const chain = defineChain({
    id: opts.chainId,
    name: `chain-${opts.chainId}`,
    nativeCurrency: { name: "native", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [opts.rpcUrl] } },
  });

  const publicClient = () =>
    (client ??= createPublicClient({
      transport: http(opts.rpcUrl, { timeout: 10_000 }),
    }) as PublicClient);
  const walletClient = () => createWalletClient({ account, chain, transport: http(opts.rpcUrl) });

  async function accessToken(): Promise<string> {
    if (token && token.expiresAt - 30_000 > Date.now()) return token.value;
    const r = await doFetch(`${base}/v1/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ principalId: opts.principalId, clientSecret: opts.clientSecret }),
    });
    const body = (await r.json().catch(() => null)) as {
      token?: string;
      expiresAt?: string;
    } | null;
    if (r.status !== 201 || !body?.token) throw new FedoraApiError(r.status, body);
    token = {
      value: body.token,
      expiresAt: Date.parse(body.expiresAt ?? "") || Date.now() + 60_000,
    };
    return token.value;
  }

  /** One logical API call; retried on network errors and 5xx with the SAME idempotency key. */
  async function api<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: T }> {
    const key = randomUUID();
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await doFetch(`${base}${prefix}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${await accessToken()}`,
            ...(method === "POST"
              ? { "idempotency-key": key, "content-type": "application/json" }
              : {}),
            ...headers,
          },
          ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
        });
        const text = await r.text();
        const parsed = text ? JSON.parse(text) : null;
        if (r.status >= 500 && attempt < 4) {
          await sleep(250 * 2 ** attempt * Math.random());
          continue;
        }
        if (r.status >= 400) throw new FedoraApiError(r.status, parsed);
        return { status: r.status, body: parsed as T };
      } catch (e) {
        if (e instanceof FedoraApiError || attempt >= 4) throw e;
        await sleep(250 * 2 ** attempt * Math.random());
      }
    }
  }

  /** Independent funding check (PRD §06 step 4): the provider trusts the chain, not the API. */
  async function verifyFunding(lease: Lease): Promise<string[]> {
    const a = lease.agreement;
    const problems: string[] = [];
    if (a.schemaVersion !== version) return ["SCHEMA_VERSION_MISMATCH"];
    if (termsHash(a) !== lease.termsHash.toLowerCase()) problems.push("TERMS_HASH_MISMATCH");
    if (a.provider.toLowerCase() !== account.address.toLowerCase()) problems.push("NOT_OUR_JOB");
    if (a.chainId !== opts.chainId || lease.chain.chainId !== opts.chainId)
      problems.push("CHAIN_MISMATCH");
    if (lease.chain.escrow.toLowerCase() !== escrow.toLowerCase()) problems.push("ESCROW_MISMATCH");
    if (problems.length > 0) return problems;
    const pc = publicClient();
    if ((await pc.getChainId()) !== opts.chainId) return ["RPC_CHAIN_MISMATCH"];
    for (let i = 0; i < 5; i++) {
      const j = await pc.readContract({
        address: escrow,
        abi: jobEscrowAbi,
        functionName: "getJob",
        args: [a.jobId],
      });
      const status = STATUS[Number(j.status)] ?? "NONE";
      if (status === "NONE") {
        await sleep(1000); // our RPC may lag the indexer's
        continue;
      }
      if (status !== "FUNDED") return [`ONCHAIN_${status}`];
      if (j.termsHash.toLowerCase() !== lease.termsHash.toLowerCase())
        problems.push("ONCHAIN_TERMS_MISMATCH");
      if (j.provider.toLowerCase() !== account.address.toLowerCase())
        problems.push("ONCHAIN_PROVIDER_MISMATCH");
      if (j.workerFee !== BigInt(a.price.worker)) problems.push("ONCHAIN_FEE_MISMATCH");
      if (BigInt(j.deliveryDeadline) !== BigInt(a.deliveryDeadline))
        problems.push("ONCHAIN_DEADLINE_MISMATCH");
      return problems;
    }
    return ["NOT_FUNDED_ONCHAIN"];
  }

  async function refuse(lease: Lease, reasons: string[]): Promise<PollOutcome> {
    await api(
      "POST",
      `/provider/jobs/${lease.jobId}/refuse`,
      { reasons },
      { "fedora-lease": lease.leaseToken },
    );
    log("job refused", { jobId: lease.jobId, reasons });
    return { kind: "refused", jobId: lease.jobId, attemptId: lease.attemptId, reasons };
  }

  /** Why this provider must not sign a quote for this agreement (empty: sign it). */
  function quoteProblems(q: PendingQuote, now: number): string[] {
    const a = q.agreement;
    const problems: string[] = [];
    const priced = Object.entries(opts.quotes?.serviceVersions ?? {}).find(
      ([svh]) => svh.toLowerCase() === a.serviceVersionHash.toLowerCase(),
    );
    if (!priced) problems.push("UNKNOWN_SERVICE_VERSION");
    else if (a.price.worker !== priced[1]) problems.push("PRICE_MISMATCH");
    if (a.provider.toLowerCase() !== account.address.toLowerCase()) problems.push("NOT_MY_ADDRESS");
    if (a.chainId !== opts.chainId) problems.push("CHAIN_MISMATCH");
    if (a.schemaVersion !== version) problems.push("SCHEMA_VERSION_MISMATCH");
    if (!(a.quoteExpiry > now)) problems.push("QUOTE_EXPIRED");
    if (!(a.quoteExpiry < a.deliveryDeadline && a.deliveryDeadline < a.reviewDeadline))
      problems.push("DEADLINES_OUT_OF_ORDER");
    try {
      if (termsHash(a) !== q.termsHash.toLowerCase()) problems.push("TERMS_HASH_MISMATCH");
    } catch {
      problems.push("AGREEMENT_INVALID");
    }
    return problems;
  }

  /** Signs (or declines) every quote waiting for this provider. Needs the `quotes` option. */
  async function signPendingQuotes(): Promise<QuoteOutcome> {
    if (!opts.quotes) throw new Error("quoting is not configured (the quotes option)");
    const out: QuoteOutcome = { signed: [], declined: [] };
    const r = await api<{ data: PendingQuote[] }>("GET", "/provider/quotes?limit=20");
    for (const q of r.body?.data ?? []) {
      const reasons = quoteProblems(q, Math.floor(Date.now() / 1000));
      try {
        if (reasons.length > 0) {
          await api("POST", `/quotes/${q.quoteId}/decline`);
          out.declined.push({ quoteId: q.quoteId, reasons });
          log("quote declined", { quoteId: q.quoteId, reasons });
          continue;
        }
        const signature = await account.signTypedData(
          quoteTypedData(opts.chainId, quoteFromAgreement(q.agreement)),
        );
        await api("POST", `/quotes/${q.quoteId}/signature`, { signature });
        out.signed.push(q.quoteId);
        log("quote signed", { quoteId: q.quoteId, jobId: q.agreement.jobId });
      } catch (e) {
        // Expired or withdrawn meanwhile: the API refuses; the next round will not list it again.
        log("quote not answered", { quoteId: q.quoteId, error: (e as Error).message });
      }
    }
    return out;
  }

  /** Time the handler may use: the runtime limit, and enough left before the deadline to deliver. */
  const handlerBudgetMs = (deliveryDeadline: number) =>
    Math.min(runtimeLimit, (deliveryDeadline - margin - Math.floor(Date.now() / 1000)) * 1000);

  /** Runs the handler for a job or trial, aborting it at the budget. */
  async function runHandler(
    lease: {
      jobId: Hex;
      agreement: AnyAgreement;
      attemptId: string;
      target: JobContext["target"];
      deliveryDeadline: number;
    },
    budgetMs: number,
  ): Promise<HandlerResult | HandlerResultV2> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budgetMs);
    try {
      return await Promise.race([
        (opts.handler as (j: unknown) => Promise<HandlerResult | HandlerResultV2>)({
          jobId: lease.jobId,
          attemptId: lease.attemptId,
          agreement: lease.agreement,
          target: lease.target,
          deliveryDeadline: lease.deliveryDeadline,
          signal: controller.signal,
        }),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener("abort", () =>
            reject(new Error("RUNTIME_LIMIT_EXCEEDED")),
          ),
        ),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Leases and runs at most one qualification trial. The same checks as a paid job apply, except the
   * on-chain funding check: a trial is never funded, and it is never submitted.
   */
  async function pollTrialOnce(): Promise<TrialOutcome> {
    // v2 qualification records its result through the platform runner; there is no v2 trial queue yet.
    if (version !== "1.0") return { kind: "idle" };
    const leased = await api<TrialLease>("POST", "/provider/trials/lease");
    if (leased.status === 204 || !leased.body) return { kind: "idle" };
    const t = leased.body;
    const lh = { "fedora-lease": t.leaseToken };
    const refuseTrial = async (reasons: string[]): Promise<TrialOutcome> => {
      await api("POST", `/provider/trials/${t.trialId}/refuse`, { reasons }, lh);
      log("trial refused", { trialId: t.trialId, reasons });
      return { kind: "refused", trialId: t.trialId, reasons };
    };
    log("trial leased", { trialId: t.trialId, qualificationId: t.qualificationId });
    try {
      const a = t.agreement;
      const problems: string[] = [];
      if (termsHash(a) !== t.termsHash.toLowerCase()) problems.push("TERMS_HASH_MISMATCH");
      if (a.provider.toLowerCase() !== account.address.toLowerCase()) problems.push("NOT_OUR_JOB");
      if (a.chainId !== opts.chainId || t.chain.chainId !== opts.chainId)
        problems.push("CHAIN_MISMATCH");
      if (t.chain.escrow.toLowerCase() !== escrow.toLowerCase()) problems.push("ESCROW_MISMATCH");
      if (problems.length > 0) return await refuseTrial(problems);
      const budgetMs = handlerBudgetMs(t.deliveryDeadline);
      if (budgetMs <= 0) return await refuseTrial(["INSUFFICIENT_TIME"]);
      const result = (await runHandler({ ...t, jobId: a.jobId }, budgetMs)) as HandlerResult;
      if ("refuse" in result) return await refuseTrial(result.refuse);
      const manifest = buildManifest({ agreement: a, attemptId: t.attemptId, ...result });
      const eh = evidenceHash(manifest);
      const deliverySignature = await account.signTypedData(
        deliveryTypedData(opts.chainId, escrow, {
          jobId: a.jobId,
          termsHash: t.termsHash,
          evidenceHash: eh,
        }) as never,
      );
      const files = Object.fromEntries(
        Object.entries(result.files).map(([name, f]) => [
          name,
          Buffer.from(f.bytes).toString("base64"),
        ]),
      );
      const delivered = await api<{ evidenceHash: Hex }>(
        "POST",
        `/provider/trials/${t.trialId}/delivery`,
        { manifest, files, deliverySignature },
        lh,
      );
      if (delivered.body.evidenceHash !== eh)
        throw new Error("platform computed a different evidenceHash");
      log("trial delivered", { trialId: t.trialId, evidenceHash: eh });
      return { kind: "delivered", trialId: t.trialId, evidenceHash: eh };
    } catch (e) {
      log("trial failed", { trialId: t.trialId, error: (e as Error).message });
      return { kind: "failed", trialId: t.trialId, error: (e as Error).message };
    }
  }

  /** Leases and completes at most one job. */
  async function pollOnce(): Promise<PollOutcome> {
    const leased = await api<Lease>("POST", "/provider/jobs/lease");
    if (leased.status === 204 || !leased.body) return { kind: "idle" };
    const lease = leased.body;
    const lh = { "fedora-lease": lease.leaseToken };
    log("job leased", { jobId: lease.jobId, attemptId: lease.attemptId });
    try {
      const problems = await verifyFunding(lease);
      if (problems.length > 0) return await refuse(lease, problems);
      await api("POST", `/provider/jobs/${lease.jobId}/ack`, {}, lh);

      const budgetMs = handlerBudgetMs(lease.deliveryDeadline);
      if (budgetMs <= 0) return await refuse(lease, ["INSUFFICIENT_TIME"]);
      const keepAlive = setInterval(() => {
        api("POST", `/provider/jobs/${lease.jobId}/ack`, {}, lh).catch(() => {});
      }, 30_000);
      let result: HandlerResult | HandlerResultV2;
      try {
        result = await runHandler(lease, budgetMs);
      } finally {
        clearInterval(keepAlive);
      }
      if ("refuse" in result) return await refuse(lease, result.refuse);

      const manifest: EvidenceManifest | EvidenceManifestV2 =
        lease.agreement.schemaVersion === "2.0"
          ? buildManifestV2({
              agreement: lease.agreement,
              attemptId: lease.attemptId,
              ...(result as Exclude<HandlerResultV2, { refuse: string[] }>),
            })
          : buildManifest({
              agreement: lease.agreement,
              attemptId: lease.attemptId,
              ...(result as Exclude<HandlerResult, { refuse: string[] }>),
            });
      const declared = await api<{ files: { name: string; uploadUrl: string }[] }>(
        "POST",
        `/provider/jobs/${lease.jobId}/artifacts`,
        { files: manifest.files },
        lh,
      );
      for (const f of declared.body.files) {
        const file = result.files[f.name] as ArtifactFile;
        const r = await doFetch(f.uploadUrl, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream" },
          body: file.bytes,
        });
        if (r.status !== 204) throw new FedoraApiError(r.status, await r.json().catch(() => null));
      }
      const eh = evidenceHash(manifest);
      const deliverySignature = await account.signTypedData(
        deliveryTypedData(opts.chainId, escrow, {
          jobId: lease.jobId,
          termsHash: lease.termsHash,
          evidenceHash: eh,
        }) as never,
      );
      const delivered = await api<{ evidenceHash: Hex }>(
        "POST",
        `/provider/jobs/${lease.jobId}/delivery`,
        { manifest, deliverySignature },
        lh,
      );
      if (delivered.body.evidenceHash !== eh)
        throw new Error("platform computed a different evidenceHash");

      const txHash = await submit(lease, eh);
      log("evidence submitted", { jobId: lease.jobId, evidenceHash: eh, txHash });
      return {
        kind: "submitted",
        jobId: lease.jobId,
        attemptId: lease.attemptId,
        evidenceHash: eh,
        txHash,
      };
    } catch (e) {
      log("job attempt failed", { jobId: lease.jobId, error: (e as Error).message });
      return {
        kind: "failed",
        jobId: lease.jobId,
        attemptId: lease.attemptId,
        error: (e as Error).message,
      };
    }
  }

  async function submit(lease: Lease, eh: Hex): Promise<Hex> {
    const pc = publicClient();
    const wallet = walletClient();
    const { request } = await pc.simulateContract({
      address: escrow,
      abi: jobEscrowAbi,
      functionName: "submit",
      args: [lease.jobId, eh],
      account,
    });
    const hash = await wallet.writeContract(request);
    const receipt = await pc.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`submit reverted in ${hash}`);
    return hash;
  }

  /** Job status as Fedora's indexer sees it (confirmed chain state). */
  async function status(jobId: Hex) {
    return (await api<Record<string, unknown>>("GET", `/jobs/${jobId}`)).body;
  }

  /** Pulls this provider's payout for a settled job, if any is still claimable. */
  async function claim(jobId: Hex): Promise<Hex | null> {
    const pc = publicClient();
    const owed = await pc.readContract({
      address: escrow,
      abi: jobEscrowAbi,
      functionName: "claimable",
      args: [jobId, account.address],
    });
    if (owed === 0n) return null;
    const hash = await walletClient().writeContract({
      address: escrow,
      abi: jobEscrowAbi,
      functionName: "claim",
      args: [jobId, account.address],
    });
    await pc.waitForTransactionReceipt({ hash });
    return hash;
  }

  /** Polls until stop() is called. Errors are logged and polling continues with backoff. */
  async function startPolling(): Promise<void> {
    running = true;
    let idle = 0;
    while (running) {
      try {
        const q = opts.quotes ? await signPendingQuotes() : { signed: [], declined: [] };
        const r = await pollOnce();
        // Paid work first; a trial only when no funded job was waiting.
        const t = r.kind === "idle" ? await pollTrialOnce() : { kind: "idle" as const };
        const busy =
          r.kind !== "idle" || t.kind !== "idle" || q.signed.length + q.declined.length > 0;
        idle = busy ? 0 : Math.min(idle + 1, 5);
      } catch (e) {
        log("poll failed", { error: (e as Error).message });
        idle = Math.min(idle + 1, 5);
      }
      if (running) await sleep((opts.pollIntervalMs ?? 2000) * (idle > 0 ? idle : 0.25));
    }
  }

  return {
    address: account.address,
    pollOnce,
    pollTrialOnce,
    signPendingQuotes,
    startPolling,
    stop: () => {
      running = false;
    },
    status,
    claim,
  };
}
