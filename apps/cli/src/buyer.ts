import { preparedMismatch, resolveTarget } from "@fedora/agent";
import type { JobStatus, Quote, Receipt } from "@fedora/buyer-sdk";
import { parseTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import { jobEscrowAbi, quoteFromAgreement, quoteToWire, termsHash } from "@fedora/qday";
import type { AnyAgreement } from "@fedora/schemas";
import { createScopedSigner, type FundingSigner, httpFundingSigner } from "@fedora/signer";
import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  defineChain,
  type Hex,
  http,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { type Ctx, client, explain, explorerTx, flag, need, tusd8, UsageError } from "./support.ts";

const JOB_ID = /^0x[0-9a-fA-F]{64}$/;
const jobArg = (ctx: Ctx): Hex => {
  const j = need(ctx, "job");
  if (!JOB_ID.test(j)) throw new UsageError("--job must be a 0x-prefixed 32-byte job ID");
  return j.toLowerCase() as Hex;
};

export async function targets(ctx: Ctx) {
  const c = await client(ctx);
  const page = await c.listTargets({ limit: 100 });
  if (ctx.json) return void ctx.io.out(JSON.stringify(page.data, null, 2));
  if (page.data.length === 0)
    return void ctx.io.out("No approved targets. An owner registers one with POST /v1/targets.");
  for (const t of page.data) {
    ctx.io.out(`${t.id}  ${t.name}  ${t.baseUrl}  (${t.dataClass}, staging only)`);
    for (const s of t.suites) ctx.io.out(`    suite ${s.suiteId}  ${s.profile}  ${s.suiteHash}`);
  }
}

export async function discover(ctx: Ctx) {
  const c = await client(ctx);
  const r = await c.discoverServices({
    capability: flag(ctx, "capability") ?? "api_validation",
    profile: flag(ctx, "profile") ?? "api-replay-v1",
  });
  if (ctx.json) return void ctx.io.out(JSON.stringify(r, null, 2));
  if (r.data.length === 0) return void ctx.io.out("No eligible services.");
  ctx.io.out(`Ranked by ${r.ranking}`);
  for (const s of r.data) {
    const q = s.qualification;
    ctx.io.out(
      `#${s.rank}  ${s.serviceVersionId}  ${s.provider.name}${s.provider.firstParty ? " (first-party)" : ""}  ` +
        `price ${tusd8(s.priceBaseUnits)}  max runtime ${s.maxRuntimeSeconds}s  ` +
        `qualification ${q ? `${q.id}, expires ${q.expiresAt ?? "never"}` : "none"}`,
    );
  }
}

export function printQuote(ctx: Ctx, q: Quote) {
  if (ctx.json) return void ctx.io.out(JSON.stringify(q, null, 2));
  const at = (s: number) => new Date(s * 1000).toISOString();
  ctx.io.out(`Quote ${q.quoteId}  ${q.status}`);
  ctx.io.out(`  job        ${q.jobId}`);
  ctx.io.out(
    `  total      ${tusd8(q.totals.total)}  (gross; reserved against the mandate even if refunded)`,
  );
  ctx.io.out(`  provider   ${tusd8(q.totals.provider)} → ${q.recipients.provider}`);
  ctx.io.out(`  evaluator  ${tusd8(q.totals.evaluator)} → ${q.recipients.evaluator}`);
  ctx.io.out(`  platform   ${tusd8(q.totals.platform)} → ${q.recipients.platform}`);
  ctx.io.out(
    `  expires    ${at(q.quoteExpiry)}; delivery by ${at(q.deliveryDeadline)}; review by ${at(q.reviewDeadline)} (chain time)`,
  );
  ctx.io.out(`  gas        ${q.gasPayer}`);
  for (const l of q.assuranceLimitations) ctx.io.out(`  limitation ${l}`);
}

export async function quote(ctx: Ctx) {
  const c = await client(ctx);
  const ref = need(ctx, "target");
  const all = (await c.listTargets({ limit: 100 })).data.filter((t) => !t.revoked);
  const target = resolveTarget(all, ref);
  if (!target) throw new UsageError(`"${ref}" is not an approved target; see \`fedora targets\``);
  const suites = target.suites.filter((s) => s.profile === "api-replay-v1");
  const suiteId = flag(ctx, "suite") ?? (suites.length === 1 ? suites[0]?.suiteId : undefined);
  if (!suiteId) throw new UsageError(`choose --suite: ${suites.map((s) => s.suiteId).join(", ")}`);
  let sv = flag(ctx, "service");
  if (!sv) {
    const d = await c.discoverServices({
      capability: "api_validation",
      profile: "api-replay-v1",
      limit: 1,
    });
    sv = d.data[0]?.serviceVersionId;
    if (!sv) throw new UsageError("no eligible service; see `fedora discover`");
  }
  const max = parseTokenAmount(need(ctx, "max", "FEDORA_MAX_TOTAL"), TUSD8_DECIMALS);
  let q = await c.requestQuote({
    serviceVersionId: sv,
    targetRef: target.id,
    suiteId,
    mandateId: need(ctx, "mandate", "FEDORA_MANDATE_ID") as Hex,
    maxTotalBaseUnits: max.toString(),
    requiredEvaluation: "api-replay-v1",
  });
  if (q.status === "PENDING_SIGNATURE" && !ctx.flags["no-wait"]) {
    if (!ctx.json)
      ctx.io.out(`Quote ${q.quoteId} requested; waiting for the provider's signature...`);
    q = await c.waitForSignedQuote(q.quoteId, {
      timeoutMs: Number(flag(ctx, "timeout") ?? 120) * 1000,
    });
  }
  printQuote(ctx, q);
  if (!ctx.json && q.status === "SIGNED") ctx.io.out(`Next: fedora fund --quote ${q.quoteId}`);
}

/**
 * The signer to fund with: the scoped signer service, or the same checks run locally with a wallet key.
 * The local policy (vault, chain, mandate) comes from YOUR configuration, never from the API's prepared
 * transaction, so a tampered transaction is refused rather than signed.
 */
export function fundingSigner(ctx: Ctx, mandateId: Hex): FundingSigner {
  const url = ctx.env.FEDORA_SIGNER_URL;
  if (url)
    return httpFundingSigner({
      url,
      token: need(ctx, "signer-token", "FEDORA_SIGNER_TOKEN"),
      fetch: ctx.fetch,
    });
  const key = ctx.env.FEDORA_WALLET_KEY as Hex | undefined;
  if (!key)
    throw new UsageError("set FEDORA_SIGNER_URL (scoped signer) or FEDORA_WALLET_KEY to fund");
  return createScopedSigner({
    privateKey: key,
    rpcUrl: need(ctx, "rpc", "QDAY_RPC_URL"),
    policy: {
      chainId: Number(need(ctx, "chain-id", "CHAIN_ID")),
      vault: need(ctx, "vault", "VAULT_ADDRESS") as Address,
      mandateIds: [mandateId],
      ...(ctx.env.FEDORA_MAX_PER_JOB
        ? { maxTotalBaseUnits: parseTokenAmount(ctx.env.FEDORA_MAX_PER_JOB, TUSD8_DECIMALS) }
        : {}),
    },
  });
}

export async function fund(ctx: Ctx) {
  const c = await client(ctx);
  const quoteId = need(ctx, "quote");
  const mandateId = need(ctx, "mandate", "FEDORA_MANDATE_ID") as Hex;
  // Bind the funding call to the signed agreement of THIS quote. The terms hash is recomputed here, the
  // prepared transaction must carry exactly the Quote derived from the agreement (every party, fee and
  // deadline) on the user's own chain and vault, and the signer gets that Quote to check again.
  let v2 = false;
  const q = await eitherVersion(
    () => c.getQuote(quoteId) as Promise<{ agreement: unknown; termsHash: string; jobId: string }>,
    async () => {
      v2 = true;
      return c.v2.getQuote(quoteId);
    },
  );
  const ag = q.agreement as unknown as AnyAgreement;
  const terms = termsHash(ag);
  if (
    terms.toLowerCase() !== q.termsHash.toLowerCase() ||
    ag.jobId.toLowerCase() !== q.jobId.toLowerCase()
  ) {
    ctx.io.err("error: the quote's terms hash or job does not match its agreement; not funding");
    return 3;
  }
  const own = {
    chainId: ctx.env.CHAIN_ID ? Number(ctx.env.CHAIN_ID) : ag.chainId,
    vault: (ctx.env.VAULT_ADDRESS ?? ag.vault) as Address,
  };
  const expected = quoteFromAgreement(ag);
  const prep = v2
    ? await c.v2.prepareJob(quoteId, mandateId)
    : await c.prepareJob(quoteId, mandateId);
  const mismatch = [
    ...(ag.chainId !== own.chainId ? ["agreement.chainId"] : []),
    ...(ag.vault.toLowerCase() !== own.vault.toLowerCase() ? ["agreement.vault"] : []),
    ...preparedMismatch(prep, expected, own),
  ];
  if (mismatch.length > 0) {
    ctx.io.err(`error: ${explain("PREPARED_TX_MISMATCH")}; not funding`);
    ctx.io.err(`  differs: ${mismatch.join(", ")}`);
    return 3;
  }
  const signer = fundingSigner(ctx, mandateId);
  const sent = await signer.fund({ ...prep.transaction, expect: quoteToWire(expected) });
  if (!sent.ok) {
    ctx.io.err("error: the scoped signer refused to fund this job");
    for (const r of sent.reasons) ctx.io.err(`  - ${explain(r)}`);
    if (sent.detail) ctx.io.err(`  detail: ${sent.detail}`);
    return 3;
  }
  const r = v2
    ? await c.v2.reportFunding(prep.jobId, sent.txHash)
    : await c.reportFunding(prep.jobId, sent.txHash);
  if (!ctx.json) {
    ctx.io.out(`Sent fundJob for job ${prep.jobId}`);
    ctx.io.out(`  tx       ${explorerTx(ctx, sent.txHash)}`);
    ctx.io.out(
      `  status   ${r.status}: a transaction hash alone never funds a job; waiting for confirmations...`,
    );
  }
  if (ctx.flags["no-wait"]) {
    if (ctx.json)
      ctx.io.out(JSON.stringify({ jobId: prep.jobId, txHash: sent.txHash, status: r.status }));
    return 0;
  }
  const job = await (v2 ? c.v2 : c).waitForJob(prep.jobId, (j) => j.status !== "FUNDING_PENDING", {
    timeoutMs: Number(flag(ctx, "timeout") ?? 180) * 1000,
    intervalMs: 1000,
  });
  if (ctx.json) return void ctx.io.out(JSON.stringify(job, null, 2));
  printJob(ctx, job);
  ctx.io.out(`Next: fedora receipt --job ${prep.jobId}`);
}

export function printJob(ctx: Ctx, j: JobStatus) {
  const at = (s: number) => new Date(s * 1000).toISOString();
  ctx.io.out(`Job ${j.jobId}  ${j.status}  (dispatch ${j.dispatch})`);
  ctx.io.out(
    `  delivery by ${at(j.deliveryDeadline)}; review by ${at(j.reviewDeadline)} (chain time)`,
  );
  ctx.io.out(`  funded     ${explorerTx(ctx, j.chain.fundedTx)}`);
  ctx.io.out(`  evidence   ${explorerTx(ctx, j.chain.evidenceTx)}`);
  ctx.io.out(`  final      ${explorerTx(ctx, j.chain.finalTx)}`);
  if (j.latestAttempt)
    ctx.io.out(`  attempt    #${j.latestAttempt.attemptNo} ${j.latestAttempt.status}`);
}

export async function status(ctx: Ctx) {
  const c = await client(ctx);
  const job = jobArg(ctx);
  const j = await eitherVersion(
    () => c.getJob(job),
    () => c.v2.getJob(job),
  );
  if (ctx.json) return void ctx.io.out(JSON.stringify(j, null, 2));
  printJob(ctx, j);
}

export function printReceipt(ctx: Ctx, r: Receipt) {
  if (ctx.json) return void ctx.io.out(JSON.stringify(r, null, 2));
  const o = r.outcome;
  ctx.io.out(`Receipt for job ${r.jobId}  ${r.status}${r.final ? "" : " (not final)"}`);
  ctx.io.out("");
  ctx.io.out("Execution (did the provider deliver work that reproduced?)");
  ctx.io.out(
    `  verdict      ${o.deliveryVerdict ?? "none yet"}${o.reasonCode ? ` (${o.reasonCode})` : ""}`,
  );
  ctx.io.out(`  meaning      ${o.meaning}`);
  ctx.io.out(
    `  evaluator    ${o.evaluator} (${shown(o.profile)})${o.inconclusiveEvaluations ? `, ${o.inconclusiveEvaluations} inconclusive run(s)` : ""}`,
  );
  ctx.io.out("");
  ctx.io.out("Findings (what the tests found in your application)");
  ctx.io.out(`  outcome      ${shown(o.subjectOutcome)}`);
  ctx.io.out(`  evidence     ${r.evidence.availability}; ${r.evidence.access}`);
  for (const f of r.evidence.files) ctx.io.out(`    ${f.name}  ${f.bytes} B  ${f.sha256}`);
  ctx.io.out("");
  ctx.io.out("Payment");
  ctx.io.out(
    `  total        ${r.fees.total.display} ${r.chain.tokenSymbol} (worker ${r.fees.worker.display}, evaluator ${r.fees.evaluator.display}, platform ${r.fees.platform.display})`,
  );
  ctx.io.out(`  funding tx   ${explorerTx(ctx, r.transactions.funding?.txHash)}`);
  ctx.io.out(`  evidence tx  ${explorerTx(ctx, r.transactions.evidence?.txHash)}`);
  ctx.io.out(`  settle tx    ${explorerTx(ctx, r.transactions.settlement?.txHash)}`);
  for (const c of r.claims) {
    ctx.io.out(
      `  ${c.role.padEnd(10)} ${c.allocated.display} ${r.chain.tokenSymbol} → ${c.beneficiary}  ${c.paid ? "paid" : "owed"}  ${explorerTx(ctx, c.claimTx)}`,
    );
  }
  ctx.io.out(`  ${r.fees.disclosure}`);
  ctx.io.out("");
  ctx.io.out(
    `Chain ${r.chain.chainId}; token ${r.chain.token} (${r.chain.decimals} decimals); escrow ${r.chain.escrow}`,
  );
  for (const l of r.limitations) ctx.io.out(`Limitation: ${l}`);
}

const shown = (v: unknown) =>
  typeof v === "string"
    ? v
    : v && typeof v === "object" && "id" in v && "version" in v
      ? `${(v as { id: string }).id}@${(v as { version: string }).version}`
      : JSON.stringify(v);

/** Runs the v1 call, or the v2 one when the record is a v2 one (v1 routes answer 404 for v2 records). */
async function eitherVersion<T>(v1: () => Promise<T>, v2: () => Promise<T>): Promise<T> {
  try {
    return await v1();
  } catch (e) {
    if ((e as { status?: number }).status === 404) return v2();
    throw e;
  }
}

export async function receipt(ctx: Ctx) {
  const c = await client(ctx);
  const job = jobArg(ctx);
  printReceipt(
    ctx,
    await eitherVersion(
      () => c.getReceipt(job),
      () => c.v2.getReceipt(job),
    ),
  );
}

const ESCROW_STATUS = ["NONE", "FUNDED", "SUBMITTED", "COMPLETED", "REJECTED", "EXPIRED"] as const;

/**
 * Permissionless timeout (PRD §13): straight to the contract, so it works even if Fedora is down.
 * Checks status and deadline on-chain, simulates, sends; with --claim also pays the vault's refund.
 */
export async function expire(ctx: Ctx) {
  const jobId = jobArg(ctx);
  const rpcUrl = need(ctx, "rpc", "QDAY_RPC_URL");
  const escrow = need(ctx, "escrow", "ESCROW_ADDRESS") as Address;
  const account = privateKeyToAccount(need(ctx, "key", "FEDORA_WALLET_KEY") as Hex);
  const pc = createPublicClient({ transport: http(rpcUrl) });
  const chainId = await pc.getChainId();
  const expected = flag(ctx, "chain-id", "CHAIN_ID");
  if (expected && Number(expected) !== chainId)
    throw new UsageError(`RPC is chain ${chainId}, expected ${expected}`);
  const chain = defineChain({
    id: chainId,
    name: `chain-${chainId}`,
    nativeCurrency: { name: "native", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });
  const job = await pc.readContract({
    address: escrow,
    abi: jobEscrowAbi,
    functionName: "getJob",
    args: [jobId],
  });
  const st = ESCROW_STATUS[Number(job.status)] ?? "NONE";
  const now = (await pc.getBlock({ blockTag: "latest" })).timestamp;
  const deadline =
    st === "FUNDED" ? job.deliveryDeadline : st === "SUBMITTED" ? job.reviewDeadline : null;
  let expireTx: Hex | null = null;
  if (st === "EXPIRED") {
    ctx.io.out("Already expired.");
  } else if (deadline === null) {
    throw new UsageError(`job is ${st} on-chain; only FUNDED or SUBMITTED jobs can expire`);
  } else if (now < BigInt(deadline)) {
    ctx.io.err(
      `not yet: the ${st === "FUNDED" ? "delivery" : "review"} deadline is in ${BigInt(deadline) - now}s (chain time)`,
    );
    return 2;
  } else {
    try {
      const { request } = await pc.simulateContract({
        address: escrow,
        abi: jobEscrowAbi,
        functionName: "expire",
        args: [jobId],
        account,
      });
      expireTx = await wallet.writeContract(request);
      await pc.waitForTransactionReceipt({ hash: expireTx });
    } catch (e) {
      throw new Error(`expire refused: ${revertName(e)}`);
    }
    if (!ctx.json)
      ctx.io.out(
        `Expired job ${jobId}; full refund credited to vault ${job.vault}\n  tx ${explorerTx(ctx, expireTx)}`,
      );
  }
  let claimTx: Hex | null = null;
  if (ctx.flags.claim) {
    const owed = await pc.readContract({
      address: escrow,
      abi: jobEscrowAbi,
      functionName: "claimable",
      args: [jobId, job.vault],
    });
    if (owed > 0n) {
      const { request } = await pc.simulateContract({
        address: escrow,
        abi: jobEscrowAbi,
        functionName: "claim",
        args: [jobId, job.vault],
        account,
      });
      claimTx = await wallet.writeContract(request);
      await pc.waitForTransactionReceipt({ hash: claimTx });
      if (!ctx.json)
        ctx.io.out(`Paid ${tusd8(owed)} to vault ${job.vault}\n  tx ${explorerTx(ctx, claimTx)}`);
    } else if (!ctx.json) ctx.io.out("Nothing left to claim for the vault.");
  }
  if (ctx.json) ctx.io.out(JSON.stringify({ jobId, expireTx, claimTx }));
}

function revertName(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError)
      return r.data?.errorName ?? r.reason ?? "reverted";
    return e.shortMessage;
  }
  return (e as Error).message;
}
