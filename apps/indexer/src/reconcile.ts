import type { Db } from "@fedora/api/db";
import { canonicalize, OnChainJobStatus, sha256Label } from "@fedora/domain";
import { jobEscrowAbi } from "@fedora/qday";
import { annotate, count, withSpan } from "@fedora/telemetry";
import { type AbiEvent, type Address, erc20Abi, type Hex, type PublicClient } from "viem";

/**
 * Audit export reconciled with the chain (plan Step 16; PRD v2 §21 "audit export matches all recorded
 * transfers and claims, including rejection/refund").
 *
 * The chain side is read here directly from the RPC, never from the indexer's tables: JobEscrow events,
 * token transfers into and out of the escrow, and the escrow's own state (`getJob`, `claimable`,
 * `totalLiabilities`, token balance) at one snapshot block. That chain view is checked against itself
 * (every funding pulled exactly its total, every payout moved exactly its claim, credits follow the
 * settlement rule, liabilities add up) and then against the platform database (job status, tx hashes,
 * claim rows). The result is one RFC 8785 canonical document with its sha256; `ok` is true only when
 * there is no discrepancy.
 *
 * The snapshot is the indexer's cursor capped at `head - confirmations`, so a lagging indexer is not
 * reported as a mismatch for blocks it has not reached yet.
 */
export interface AuditExportOptions {
  /** A pool or a transaction: tests read inside a transaction they roll back. */
  sql: Db;
  client: PublicClient;
  chainId: number;
  escrow: Address;
  /** Escrow deployment block: transfers and events before it do not exist. */
  fromBlock: bigint;
  confirmations: number;
  batchSize?: number;
  /** Fixed snapshot block (tests, re-runs). Defaults to the indexer cursor capped at the confirmed head. */
  atBlock?: bigint;
  /** Clock for `generatedAt` (tests pass a fixed one so the hash is reproducible). */
  now?: () => Date;
}

export type DiscrepancyCode =
  | "FUNDING_TRANSFER_MISSING"
  | "PAYOUT_TRANSFER_MISSING"
  | "UNEXPLAINED_OUTFLOW"
  | "ONCHAIN_STATUS_MISMATCH"
  | "FEES_DO_NOT_MATCH_FUNDING"
  | "CREDITS_BREAK_SETTLEMENT_RULE"
  | "CLAIMABLE_MISMATCH"
  | "LIABILITIES_MISMATCH"
  | "INSOLVENT"
  | "DB_STATUS_MISMATCH"
  | "DB_TX_MISMATCH"
  | "DB_CLAIM_MISMATCH"
  | "DB_PRICE_MISMATCH"
  | "DB_JOB_MISSING_ON_CHAIN";

export interface Discrepancy {
  code: DiscrepancyCode;
  jobId: string | null;
  detail: string;
}

export interface AuditClaim {
  beneficiary: string;
  credited: string;
  paid: string;
  claimable: string;
  creditTx: string | null;
  paidTx: string | null;
}

export interface AuditJob {
  jobId: string;
  /** Platform job row id, or null for a job on the shared escrow that this platform did not quote. */
  jobRowId: string | null;
  status: OnChainJobStatus;
  vault: string;
  provider: string;
  evaluator: string;
  fees: { worker: string; evaluator: string; platform: string; total: string };
  fundedTx: string;
  finalTx: string | null;
  /** COMPLETED pays out; REJECTED and EXPIRED refund the vault (and REJECTED pays the evaluator). */
  settlement: "OPEN" | "PAID_OUT" | "REJECTED_REFUND" | "EXPIRED_REFUND";
  refunded: string;
  claims: AuditClaim[];
}

export interface AuditTransfer {
  txHash: string;
  logIndex: number;
  block: string;
  direction: "IN" | "OUT";
  from: string;
  to: string;
  amount: string;
  /** FUNDING and CLAIM_PAYOUT are explained by an escrow event in the same tx. */
  kind: "FUNDING" | "CLAIM_PAYOUT" | "UNCREDITED_DEPOSIT" | "UNEXPLAINED";
  jobId: string | null;
}

export interface AuditExportDoc {
  type: "fedora.audit-export";
  schemaVersion: "1.0";
  generatedAt: string;
  chainId: number;
  escrow: string;
  token: string;
  range: { fromBlock: string; toBlock: string; toBlockHash: string };
  totals: {
    escrowBalance: string;
    totalLiabilities: string;
    expectedLiabilities: string;
    /** Balance above liabilities: tokens sent to the escrow directly, never credited to anyone (SC-05). */
    uncreditedSurplus: string;
    fundedIn: string;
    paidOut: string;
    refundedToVaults: string;
  };
  jobs: AuditJob[];
  transfers: AuditTransfer[];
  /** Platform jobs still waiting for funding (nothing on chain to reconcile). */
  pendingFunding: number;
  discrepancies: Discrepancy[];
  ok: boolean;
}

const ESCROW_EVENTS = jobEscrowAbi.filter(
  (x) =>
    x.type === "event" &&
    ["JobFunded", "JobFinalized", "ClaimCredited", "ClaimPaid"].includes(x.name as string),
) as unknown as AbiEvent[];
const TRANSFER = erc20Abi.find((x) => x.type === "event" && x.name === "Transfer") as AbiEvent;
const STATUS_NAMES = Object.keys(OnChainJobStatus) as OnChainJobStatus[];

interface ChainLog {
  eventName: string;
  args: Record<string, unknown>;
  transactionHash: Hex;
  logIndex: number;
  blockNumber: bigint;
}

interface ChainJob {
  jobId: Hex;
  vault: string;
  provider: string;
  total: bigint;
  fundedTx: string;
  finalStatus: OnChainJobStatus | null;
  finalTx: string | null;
  credited: Map<string, { amount: bigint; tx: string }>;
  paid: Map<string, { amount: bigint; tx: string }>;
}

const lc = (x: unknown) => String(x).toLowerCase();

export function buildAuditExport(
  o: AuditExportOptions,
): Promise<{ doc: AuditExportDoc; sha256: string }> {
  return withSpan("audit.export", {}, () => buildUntraced(o));
}

async function buildUntraced(
  o: AuditExportOptions,
): Promise<{ doc: AuditExportDoc; sha256: string }> {
  const { sql, client, chainId } = o;
  const escrow = o.escrow.toLowerCase() as Address;
  const batch = BigInt(Math.min(o.batchSize ?? 1000, 1000));

  const token = lc(
    await client.readContract({ address: escrow, abi: jobEscrowAbi, functionName: "token" }),
  ) as Address;
  let to = o.atBlock;
  if (to === undefined) {
    const head = await client.getBlockNumber({ cacheTime: 0 });
    const confirmed = head - BigInt(o.confirmations);
    const [c] = await sql<{ last_block: string }[]>`
      SELECT last_block::text FROM chain_cursors WHERE chain_id = ${chainId} AND contract = ${escrow}`;
    to = c && BigInt(c.last_block) < confirmed ? BigInt(c.last_block) : confirmed;
  }
  const toBlockHash = lc((await client.getBlock({ blockNumber: to })).hash);

  // ---------------------------------------------------------------- chain: logs
  const escrowLogs: ChainLog[] = [];
  const transferLogs: ChainLog[] = [];
  for (let from = o.fromBlock; from <= to; from += batch) {
    const end = from + batch - 1n < to ? from + batch - 1n : to;
    const [ev, tin, tout] = await Promise.all([
      client.getLogs({ address: escrow, events: ESCROW_EVENTS, fromBlock: from, toBlock: end }),
      client.getLogs({
        address: token,
        event: TRANSFER,
        args: { to: escrow },
        fromBlock: from,
        toBlock: end,
      }),
      client.getLogs({
        address: token,
        event: TRANSFER,
        args: { from: escrow },
        fromBlock: from,
        toBlock: end,
      }),
    ]);
    escrowLogs.push(...(ev as unknown as ChainLog[]));
    transferLogs.push(...(tin as unknown as ChainLog[]), ...(tout as unknown as ChainLog[]));
  }
  const order = (a: ChainLog, b: ChainLog) =>
    a.blockNumber === b.blockNumber
      ? a.logIndex - b.logIndex
      : a.blockNumber < b.blockNumber
        ? -1
        : 1;
  escrowLogs.sort(order);
  transferLogs.sort(order);

  const discrepancies: Discrepancy[] = [];
  const flag = (code: DiscrepancyCode, jobId: string | null, detail: string) =>
    discrepancies.push({ code, jobId, detail });

  const chainJobs = new Map<string, ChainJob>();
  for (const l of escrowLogs) {
    const jobId = lc(l.args.jobId);
    const tx = lc(l.transactionHash);
    if (l.eventName === "JobFunded") {
      chainJobs.set(jobId, {
        jobId: jobId as Hex,
        vault: lc(l.args.vault),
        provider: lc(l.args.provider),
        total: l.args.total as bigint,
        fundedTx: tx,
        finalStatus: null,
        finalTx: null,
        credited: new Map(),
        paid: new Map(),
      });
      continue;
    }
    const j = chainJobs.get(jobId);
    if (!j) continue; // cannot happen on JobEscrow: every other event needs a funded job
    if (l.eventName === "JobFinalized") {
      j.finalStatus = STATUS_NAMES[Number(l.args.status)]!;
      j.finalTx = tx;
    } else {
      const who = lc(l.args.beneficiary);
      const map = l.eventName === "ClaimCredited" ? j.credited : j.paid;
      const prev = map.get(who);
      map.set(who, { amount: (prev?.amount ?? 0n) + (l.args.amount as bigint), tx });
    }
  }

  // ---------------------------------------------------------------- chain: transfers
  const transfers: AuditTransfer[] = [];
  const matched = new Set<string>();
  const key = (tx: string, a: string, amt: bigint) => `${tx}|${a}|${amt}`;
  const fundings = new Map<string, string>(); // tx|vault|total → jobId
  const payouts = new Map<string, string>(); // tx|beneficiary|amount → jobId
  for (const l of escrowLogs) {
    const tx = lc(l.transactionHash);
    if (l.eventName === "JobFunded")
      fundings.set(key(tx, lc(l.args.vault), l.args.total as bigint), lc(l.args.jobId));
    if (l.eventName === "ClaimPaid")
      payouts.set(key(tx, lc(l.args.beneficiary), l.args.amount as bigint), lc(l.args.jobId));
  }
  let fundedIn = 0n;
  let paidOut = 0n;
  for (const l of transferLogs) {
    const from = lc(l.args.from);
    const dest = lc(l.args.to);
    const amount = l.args.value as bigint;
    const tx = lc(l.transactionHash);
    const inbound = dest === escrow;
    const k = key(tx, inbound ? from : dest, amount);
    const jobId = (inbound ? fundings : payouts).get(k) ?? null;
    let kind: AuditTransfer["kind"];
    if (jobId && !matched.has(k)) {
      matched.add(k);
      kind = inbound ? "FUNDING" : "CLAIM_PAYOUT";
      if (inbound) fundedIn += amount;
      else paidOut += amount;
    } else {
      kind = inbound ? "UNCREDITED_DEPOSIT" : "UNEXPLAINED";
      if (!inbound) flag("UNEXPLAINED_OUTFLOW", null, `${amount} to ${dest} in ${tx}`);
    }
    transfers.push({
      txHash: tx,
      logIndex: l.logIndex,
      block: l.blockNumber.toString(),
      direction: inbound ? "IN" : "OUT",
      from,
      to: dest,
      amount: amount.toString(),
      kind,
      jobId: kind === "FUNDING" || kind === "CLAIM_PAYOUT" ? jobId : null,
    });
  }
  for (const [k, jobId] of fundings)
    if (!matched.has(k))
      flag("FUNDING_TRANSFER_MISSING", jobId, `no token transfer for JobFunded ${k}`);
  for (const [k, jobId] of payouts)
    if (!matched.has(k))
      flag("PAYOUT_TRANSFER_MISSING", jobId, `no token transfer for ClaimPaid ${k}`);

  // ---------------------------------------------------------------- chain: state at the snapshot
  const read = <T>(functionName: string, args: unknown[] = []) =>
    client.readContract({
      address: escrow,
      abi: jobEscrowAbi,
      functionName,
      args,
      blockNumber: to,
    } as never) as Promise<T>;
  const [escrowBalance, totalLiabilities] = await Promise.all([
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [escrow],
      blockNumber: to,
    }),
    read<bigint>("totalLiabilities"),
  ]);

  const platformAddr = lc(await read<Address>("platform"));

  // ---------------------------------------------------------------- database side
  const dbJobs = await sql<
    {
      id: string;
      job_id: string;
      status: string;
      funded_tx: string | null;
      final_tx: string | null;
      price: { worker: string; evaluator: string; platform: string };
    }[]
  >`SELECT j.id, j.job_id, j.status, j.funded_tx, j.final_tx, q.agreement->'price' AS price
      FROM jobs j JOIN quotes q ON q.id = j.quote_id
     WHERE j.chain_id = ${chainId} ORDER BY j.job_id`;
  const dbByJob = new Map(dbJobs.map((r) => [r.job_id, r]));
  const dbClaims = await sql<
    {
      job_id: string;
      beneficiary: string;
      credited: string;
      paid: string;
      credit_tx: string | null;
      paid_tx: string | null;
    }[]
  >`SELECT j.job_id, c.beneficiary, c.credited::text, c.paid::text, c.credit_tx, c.paid_tx
      FROM claims c JOIN jobs j ON j.id = c.job_row_id WHERE j.chain_id = ${chainId}`;

  // ---------------------------------------------------------------- per job
  const jobs: AuditJob[] = [];
  let expectedLiabilities = 0n;
  let refundedToVaults = 0n;
  for (const j of chainJobs.values()) {
    const s = await read<{
      evaluator: Address;
      status: number;
      workerFee: bigint;
      evaluatorFee: bigint;
      platformFee: bigint;
    }>("getJob", [j.jobId]);
    const status = STATUS_NAMES[s.status]!;
    const evaluator = lc(s.evaluator);
    const fees = { worker: s.workerFee, evaluator: s.evaluatorFee, platform: s.platformFee };
    const feeTotal = fees.worker + fees.evaluator + fees.platform;
    if (feeTotal !== j.total)
      flag("FEES_DO_NOT_MATCH_FUNDING", j.jobId, `fees ${feeTotal} vs funded ${j.total}`);
    const expectedStatus = j.finalStatus ?? (status === "SUBMITTED" ? "SUBMITTED" : "FUNDED");
    if (status !== expectedStatus)
      flag("ONCHAIN_STATUS_MISMATCH", j.jobId, `getJob ${status} vs events ${expectedStatus}`);

    // The settlement rule (JobEscrow.settle / expire): who must have been credited, and how much.
    const rule = new Map<string, bigint>();
    const add = (who: string, amt: bigint) => {
      if (amt > 0n) rule.set(who, (rule.get(who) ?? 0n) + amt);
    };
    if (status === "COMPLETED") {
      add(j.provider, fees.worker);
      add(evaluator, fees.evaluator);
      add(platformAddr, fees.platform);
    } else if (status === "REJECTED") {
      add(evaluator, fees.evaluator);
      add(j.vault, fees.worker + fees.platform);
    } else if (status === "EXPIRED") {
      add(j.vault, feeTotal);
    }
    const creditedNow = new Map([...j.credited].map(([w, c]) => [w, c.amount]));
    const same =
      rule.size === creditedNow.size && [...rule].every(([w, a]) => creditedNow.get(w) === a);
    if (!same)
      flag(
        "CREDITS_BREAK_SETTLEMENT_RULE",
        j.jobId,
        `${status}: expected ${JSON.stringify(Object.fromEntries([...rule].map(([w, a]) => [w, a.toString()])))}`,
      );

    const claims: AuditClaim[] = [];
    for (const [who, c] of j.credited) {
      const paid = j.paid.get(who)?.amount ?? 0n;
      const onchain = await read<bigint>("claimable", [j.jobId, who]);
      if (onchain !== c.amount - paid)
        flag("CLAIMABLE_MISMATCH", j.jobId, `${who}: claimable ${onchain} vs ${c.amount - paid}`);
      expectedLiabilities += c.amount - paid;
      claims.push({
        beneficiary: who,
        credited: c.amount.toString(),
        paid: paid.toString(),
        claimable: onchain.toString(),
        creditTx: c.tx,
        paidTx: j.paid.get(who)?.tx ?? null,
      });
    }
    claims.sort((a, b) => (a.beneficiary < b.beneficiary ? -1 : 1));
    if (status === "FUNDED" || status === "SUBMITTED") expectedLiabilities += feeTotal;
    const refunded = status === "EXPIRED" || status === "REJECTED" ? (rule.get(j.vault) ?? 0n) : 0n;
    refundedToVaults += refunded;

    // Database projection of this job.
    const db = dbByJob.get(j.jobId);
    if (db) {
      if (db.status !== status)
        flag("DB_STATUS_MISMATCH", j.jobId, `db ${db.status} vs chain ${status}`);
      if (db.funded_tx !== j.fundedTx)
        flag("DB_TX_MISMATCH", j.jobId, `funded_tx ${db.funded_tx} vs ${j.fundedTx}`);
      if ((db.final_tx ?? null) !== j.finalTx)
        flag("DB_TX_MISMATCH", j.jobId, `final_tx ${db.final_tx} vs ${j.finalTx}`);
      const price =
        BigInt(db.price.worker) + BigInt(db.price.evaluator) + BigInt(db.price.platform);
      if (
        BigInt(db.price.worker) !== fees.worker ||
        BigInt(db.price.evaluator) !== fees.evaluator ||
        BigInt(db.price.platform) !== fees.platform
      )
        flag("DB_PRICE_MISMATCH", j.jobId, `agreement ${price} vs chain ${feeTotal}`);
      const mine = dbClaims.filter((c) => c.job_id === j.jobId);
      const want = claims.map(
        (c) => `${c.beneficiary}:${c.credited}:${c.paid}:${c.creditTx}:${c.paidTx}`,
      );
      const have = mine
        .map((c) => `${c.beneficiary}:${c.credited}:${c.paid}:${c.credit_tx}:${c.paid_tx}`)
        .sort();
      if (want.join() !== have.join())
        flag("DB_CLAIM_MISMATCH", j.jobId, `db [${have.join(", ")}] vs chain [${want.join(", ")}]`);
    }

    jobs.push({
      jobId: j.jobId,
      jobRowId: db?.id ?? null,
      status,
      vault: j.vault,
      provider: j.provider,
      evaluator,
      fees: {
        worker: fees.worker.toString(),
        evaluator: fees.evaluator.toString(),
        platform: fees.platform.toString(),
        total: feeTotal.toString(),
      },
      fundedTx: j.fundedTx,
      finalTx: j.finalTx,
      settlement:
        status === "COMPLETED"
          ? "PAID_OUT"
          : status === "REJECTED"
            ? "REJECTED_REFUND"
            : status === "EXPIRED"
              ? "EXPIRED_REFUND"
              : "OPEN",
      refunded: refunded.toString(),
      claims,
    });
  }

  let pendingFunding = 0;
  for (const db of dbJobs) {
    if (chainJobs.has(db.job_id)) continue;
    if (db.status === "FUNDING_PENDING") pendingFunding++;
    else flag("DB_JOB_MISSING_ON_CHAIN", db.job_id, `db ${db.status} but no JobFunded up to ${to}`);
  }
  for (const c of dbClaims)
    if (!chainJobs.has(c.job_id))
      flag("DB_CLAIM_MISMATCH", c.job_id, `claim row for ${c.beneficiary} with no chain job`);

  if (totalLiabilities !== expectedLiabilities)
    flag(
      "LIABILITIES_MISMATCH",
      null,
      `totalLiabilities ${totalLiabilities} vs events ${expectedLiabilities}`,
    );
  if (escrowBalance < totalLiabilities)
    flag("INSOLVENT", null, `balance ${escrowBalance} < liabilities ${totalLiabilities}`);

  jobs.sort((a, b) => (a.jobId < b.jobId ? -1 : 1));
  const doc: AuditExportDoc = {
    type: "fedora.audit-export",
    schemaVersion: "1.0",
    generatedAt: (o.now ?? (() => new Date()))().toISOString(),
    chainId,
    escrow,
    token,
    range: { fromBlock: o.fromBlock.toString(), toBlock: to.toString(), toBlockHash },
    totals: {
      escrowBalance: escrowBalance.toString(),
      totalLiabilities: totalLiabilities.toString(),
      expectedLiabilities: expectedLiabilities.toString(),
      uncreditedSurplus: (escrowBalance > totalLiabilities
        ? escrowBalance - totalLiabilities
        : 0n
      ).toString(),
      fundedIn: fundedIn.toString(),
      paidOut: paidOut.toString(),
      refundedToVaults: refundedToVaults.toString(),
    },
    jobs,
    transfers,
    pendingFunding,
    discrepancies,
    ok: discrepancies.length === 0,
  };
  count("fedora.reconciliation.discrepancies", { "fedora.block": to }, discrepancies.length);
  annotate({ "fedora.block": to, "fedora.discrepancies": discrepancies.length });
  return { doc, sha256: sha256Label(canonicalize(doc)) };
}
