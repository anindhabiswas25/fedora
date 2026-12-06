import { audit, outbox } from "@fedora/api/audit";
import type { Db, Sql } from "@fedora/api/db";
import { ensureJobRow, JOB_COLUMNS, type JobRow, jobAgreement } from "@fedora/api/jobs";
import { jobEscrowAbi } from "@fedora/qday";
import { annotate, count, observe, withSpan } from "@fedora/telemetry";
import { type AbiEvent, type Address, type Hex, type PublicClient, toEventSelector } from "viem";
import {
  deriveJob,
  type EventName,
  type IndexedEvent,
  type ProjectedStatus,
  transitionEvents,
} from "./project.ts";

/**
 * Confirmed-event indexer for JobEscrow (PRD §23, ADR-005).
 *
 *  - Scans only up to `head - confirmations`, in windows of at most `batchSize` (≤ 1,000 on Aevum),
 *    re-reading `overlap` blocks each time. Logs are deduplicated by (chain, blockHash, logIndex).
 *  - Remembers the hash of every block it relied on. Because a block hash commits to all its ancestors,
 *    checking the newest remembered block proves the rest; on a mismatch it walks back to the fork point,
 *    marks later events non-canonical and derives the affected jobs again (orphan rollback).
 *  - If a job's canonical funding disappears, dispatch is STOPPED and open leases are revoked.
 * Projection writes and their outbox rows commit in one transaction with the cursor.
 */
export interface IndexerOptions {
  sql: Sql;
  client: PublicClient;
  chainId: number;
  escrow: Address;
  confirmations: number;
  /** Escrow deployment block: nothing earlier is scanned. */
  startBlock: bigint;
  batchSize?: number;
  overlap?: number;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

const NAMES = new Set<EventName>([
  "JobFunded",
  "EvidenceSubmitted",
  "JobFinalized",
  "ClaimCredited",
  "ClaimPaid",
]);
const EVENTS = jobEscrowAbi.filter(
  (x) => x.type === "event" && NAMES.has(x.name as EventName),
) as unknown as AbiEvent[];

const ZERO_HASH = `0x${"0".repeat(64)}`;
const RANK: Record<ProjectedStatus, number> = {
  FUNDING_PENDING: 0,
  FUNDED: 1,
  SUBMITTED: 2,
  COMPLETED: 3,
  REJECTED: 3,
  EXPIRED: 3,
};

function argsJson(args: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = typeof v === "string" ? v.toLowerCase() : String(v);
  }
  return out;
}

export interface ScanResult {
  from: bigint | null;
  to: bigint | null;
  events: number;
  reorgedFrom: bigint | null;
  caughtUp: boolean;
}

export function createIndexer(opts: IndexerOptions) {
  const { sql, client, chainId } = opts;
  const escrow = opts.escrow.toLowerCase() as Address;
  const batch = BigInt(Math.min(opts.batchSize ?? 1000, 1000));
  const overlap = BigInt(opts.overlap ?? Math.max(opts.confirmations, 1));
  const log = opts.log ?? (() => {});

  async function blockHash(n: bigint): Promise<{ hash: Hex; time: bigint }> {
    if (n < 0n) return { hash: ZERO_HASH as Hex, time: 0n };
    const b = await client.getBlock({ blockNumber: n });
    return { hash: b.hash!.toLowerCase() as Hex, time: b.timestamp };
  }

  async function cursor(): Promise<{ block: bigint; hash: string }> {
    const [c] = await sql<{ last_block: string; last_hash: string }[]>`
      SELECT last_block::text, last_hash FROM chain_cursors WHERE chain_id = ${chainId} AND contract = ${escrow}`;
    if (c) return { block: BigInt(c.last_block), hash: c.last_hash };
    const start = opts.startBlock - 1n;
    const { hash } = await blockHash(start);
    await sql`INSERT INTO chain_cursors (chain_id, contract, last_block, last_hash)
              VALUES (${chainId}, ${escrow}, ${start.toString()}, ${hash}) ON CONFLICT DO NOTHING`;
    return { block: start, hash };
  }

  /**
   * Returns the first block number that is no longer canonical, or null. An RPC error (including a
   * lagging node that does not have the block yet) is "unknown", never "orphaned": it propagates and
   * the scan is retried, so a flaky RPC cannot roll back real events or stop dispatch.
   */
  async function findFork(): Promise<bigint | null> {
    const stored = await sql<{ number: string; hash: string }[]>`
      SELECT number::text, hash FROM chain_blocks WHERE chain_id = ${chainId} ORDER BY number DESC LIMIT 256`;
    let fork: bigint | null = null;
    for (const b of stored) {
      const n = BigInt(b.number);
      const canonical = await client.getBlock({ blockNumber: n });
      if (canonical.hash?.toLowerCase() === b.hash) break; // ancestors are committed by this hash
      fork = n;
    }
    return fork;
  }

  async function rollback(fork: bigint): Promise<void> {
    await sql.begin(async (tx) => {
      const affected = await tx<{ job_id: string }[]>`
        UPDATE chain_events SET canonical = false, orphaned_at = now()
         WHERE chain_id = ${chainId} AND contract = ${escrow} AND canonical AND block_number >= ${fork.toString()}
         RETURNING job_id`;
      await tx`DELETE FROM chain_blocks WHERE chain_id = ${chainId} AND number >= ${fork.toString()}`;
      const prev = await blockHash(fork - 1n);
      await tx`UPDATE chain_cursors SET last_block = ${(fork - 1n).toString()}, last_hash = ${prev.hash}, updated_at = now()
                WHERE chain_id = ${chainId} AND contract = ${escrow}`;
      for (const jobId of new Set(affected.map((r) => r.job_id))) {
        await projectJob(tx, jobId, `reorg:${fork}`);
      }
      await audit(tx, {
        orgId: null,
        actorId: null,
        action: "chain.reorg",
        decision: "INFO",
        reason: "ORPHANED_BLOCKS",
        subject: `${chainId}:${fork}`,
        correlationId: `reorg:${fork}`,
        metadata: { forkBlock: fork.toString(), orphanedEvents: affected.length },
      });
    });
    count("fedora.chain.reorgs");
    log("reorg: rolled back", { fork: fork.toString() });
  }

  /** One pass: reorg check, then at most one window of confirmed logs. */
  async function scanOnce(): Promise<ScanResult> {
    const fork = await findFork();
    if (fork !== null) await rollback(fork);

    const c = await cursor();
    const head = await client.getBlockNumber();
    const safe = head - BigInt(opts.confirmations);
    const next = c.block + 1n;
    if (next > safe) return { from: null, to: null, events: 0, reorgedFrom: fork, caughtUp: true };
    const from = next - overlap > opts.startBlock ? next - overlap : opts.startBlock;
    const to = from + batch - 1n < safe ? from + batch - 1n : safe;

    const toBefore = await blockHash(to);
    const logs = await client.getLogs({
      address: escrow,
      events: EVENTS,
      fromBlock: from,
      toBlock: to,
    });
    const hashes = new Map<bigint, { hash: Hex; time: bigint }>([[to, toBefore]]);
    for (const l of logs) {
      const n = l.blockNumber as bigint;
      if (!hashes.has(n)) hashes.set(n, await blockHash(n));
      if (hashes.get(n)!.hash !== (l.blockHash as string).toLowerCase()) {
        log("log block hash is not canonical; retrying later", { block: n.toString() });
        return { from, to, events: 0, reorgedFrom: fork, caughtUp: false };
      }
    }
    if ((await blockHash(to)).hash !== toBefore.hash) {
      return { from, to, events: 0, reorgedFrom: fork, caughtUp: false };
    }

    let inserted = 0;
    await sql.begin(async (tx) => {
      const touched = new Set<string>();
      for (const [n, b] of hashes) {
        await tx`INSERT INTO chain_blocks (chain_id, number, hash, block_time)
                 VALUES (${chainId}, ${n.toString()}, ${b.hash}, ${b.time.toString()})
                 ON CONFLICT (chain_id, number) DO UPDATE SET hash = EXCLUDED.hash, block_time = EXCLUDED.block_time`;
      }
      for (const l of logs) {
        const decoded = l as unknown as {
          eventName: EventName;
          args: Record<string, unknown> & { jobId: Hex };
        };
        const jobId = decoded.args.jobId.toLowerCase();
        const r = await tx`
          INSERT INTO chain_events (chain_id, contract, block_number, block_hash, block_time, tx_hash, log_index,
                                    name, job_id, args)
          VALUES (${chainId}, ${escrow}, ${(l.blockNumber as bigint).toString()}, ${(l.blockHash as string).toLowerCase()},
                  ${hashes.get(l.blockNumber as bigint)!.time.toString()}, ${(l.transactionHash as string).toLowerCase()},
                  ${l.logIndex as number}, ${decoded.eventName}, ${jobId}, ${tx.json(argsJson(decoded.args))})
          ON CONFLICT (chain_id, block_hash, log_index) DO UPDATE SET canonical = true, orphaned_at = NULL
            WHERE NOT chain_events.canonical
          RETURNING id`; // a known canonical log is a no-op; one orphaned earlier and seen again is restored
        if (r.length > 0) {
          inserted++;
          touched.add(jobId);
        }
      }
      for (const jobId of touched) await projectJob(tx, jobId, `block:${to}`);
      await tx`UPDATE chain_cursors SET last_block = ${to.toString()}, last_hash = ${toBefore.hash}, updated_at = now()
                WHERE chain_id = ${chainId} AND contract = ${escrow}`;
    });
    if (inserted > 0)
      log("indexed", { from: from.toString(), to: to.toString(), events: inserted });
    return { from, to, events: inserted, reorgedFrom: fork, caughtUp: to === safe };
  }

  /** Scans until caught up with the confirmed head. */
  async function catchUp(maxPasses = 1000): Promise<void> {
    for (let i = 0; i < maxPasses; i++) {
      const r = await scanOnce();
      if (r.caughtUp) return;
    }
  }

  /** Re-derives one job from its canonical events and records what changed (in the caller's transaction). */
  function projectJob(tx: Db, chainJobId: string, correlationId: string): Promise<void> {
    return withSpan(
      "indexer.project_job",
      { "fedora.job_id": chainJobId, "fedora.correlation_id": correlationId },
      () => projectJobUntraced(tx, chainJobId, correlationId),
    );
  }

  async function projectJobUntraced(
    tx: Db,
    chainJobId: string,
    correlationId: string,
  ): Promise<void> {
    const job = await ensureJobRow(tx, chainJobId);
    if (!job) return; // not a job of this platform
    const [locked] = await tx<
      JobRow[]
    >`SELECT ${tx.unsafe(JOB_COLUMNS)} FROM jobs WHERE id = ${job.id} FOR UPDATE`;
    const old = locked as JobRow;
    const agreement = await jobAgreement(tx, old.id);
    const rows = await tx<
      {
        name: EventName;
        block_number: string;
        block_time: string;
        log_index: number;
        tx_hash: string;
        args: Record<string, string>;
      }[]
    >`SELECT name, block_number::text, block_time::text, log_index, tx_hash, args FROM chain_events
       WHERE chain_id = ${chainId} AND contract = ${escrow} AND job_id = ${old.job_id} AND canonical`;
    const events: IndexedEvent[] = rows.map((r) => ({
      name: r.name,
      blockNumber: BigInt(r.block_number),
      blockTime: BigInt(r.block_time),
      logIndex: r.log_index,
      txHash: r.tx_hash,
      args: r.args,
    }));
    const { projection: p, anomalies } = deriveJob(events, {
      termsHash: old.terms_hash,
      vault: agreement.vault,
      provider: agreement.provider,
    });

    annotate({
      "fedora.job_row_id": old.id,
      "fedora.quote_id": old.quote_id,
      "fedora.status": p.status,
      "fedora.tx_hash": p.finalTx ?? p.evidenceTx ?? p.fundedTx,
    });
    if (old.status === "FUNDING_PENDING" && p.status !== "FUNDING_PENDING" && p.fundedAt !== null) {
      // From the funding block's time to the moment this platform treats it as confirmed.
      observe("fedora.chain.confirmation_delay", Date.now() / 1000 - Number(p.fundedAt));
    }
    const regressed = RANK[p.status] < RANK[old.status];
    const fundingLost = regressed && p.status === "FUNDING_PENDING";
    const dispatch = fundingLost ? "STOPPED" : old.dispatch;
    await tx`UPDATE jobs SET status = ${p.status}, dispatch = ${dispatch}, terms_mismatch = ${p.termsMismatch},
                             funded_tx = ${p.fundedTx}, funded_block = ${p.fundedBlock?.toString() ?? null},
                             funded_at = ${p.fundedAt?.toString() ?? null}, evidence_hash = ${p.evidenceHash},
                             evidence_tx = ${p.evidenceTx}, final_tx = ${p.finalTx},
                             final_at = ${p.finalAt?.toString() ?? null}, reason_hash = ${p.reasonHash},
                             row_version = row_version + 1, updated_at = now()
              WHERE id = ${old.id}`;

    const base = { jobId: old.job_id, jobRowId: old.id, quoteId: old.quote_id };
    if (regressed) {
      await audit(tx, {
        orgId: old.org_id,
        actorId: null,
        action: "job.projection_rolled_back",
        decision: "INFO",
        reason: fundingLost ? "CANONICAL_FUNDING_LOST" : "CANONICAL_EVENTS_ORPHANED",
        subject: old.job_id,
        correlationId,
        metadata: { from: old.status, to: p.status },
      });
    }
    if (fundingLost) {
      const revoked = await tx`UPDATE executions SET status = 'ABANDONED'
                                WHERE job_row_id = ${old.id} AND status IN ('LEASED', 'ACKED') RETURNING id`;
      await outbox(tx, {
        orgId: old.org_id,
        type: "job.funding_reverted",
        payload: { ...base, revokedLeases: revoked.length },
        correlationId,
      });
    }
    for (const type of transitionEvents(old.status, p.status)) {
      await outbox(tx, {
        orgId: old.org_id,
        type,
        payload: {
          ...base,
          status: p.status,
          txHash:
            type === "job.funding_confirmed"
              ? p.fundedTx
              : type === "job.evidence_confirmed"
                ? p.evidenceTx
                : p.finalTx,
          ...(type === "job.evidence_confirmed" ? { evidenceHash: p.evidenceHash } : {}),
        },
        correlationId,
      });
    }

    const before = new Map(
      (
        await tx<{ beneficiary: string; paid: string }[]>`
          SELECT beneficiary, paid::text FROM claims WHERE job_row_id = ${old.id}`
      ).map((r) => [r.beneficiary, BigInt(r.paid)]),
    );
    await tx`DELETE FROM claims WHERE job_row_id = ${old.id}`;
    for (const [who, c] of p.claims) {
      await tx`INSERT INTO claims (job_row_id, beneficiary, credited, paid, credit_tx, paid_tx)
               VALUES (${old.id}, ${who}, ${c.credited.toString()}, ${c.paid.toString()}, ${c.creditTx}, ${c.paidTx})`;
      if (c.paid > (before.get(who) ?? 0n)) {
        await outbox(tx, {
          orgId: old.org_id,
          type: "job.claim_paid",
          payload: { ...base, beneficiary: who, baseUnits: c.paid.toString(), txHash: c.paidTx },
          correlationId,
        });
      }
    }
    for (const a of anomalies) {
      await audit(tx, {
        orgId: old.org_id,
        actorId: null,
        action: "job.chain_anomaly",
        decision: "INFO",
        reason: "UNEXPECTED_EVENT",
        subject: old.job_id,
        correlationId,
        metadata: { detail: a },
      });
    }
  }

  /**
   * Records what each client-reported funding tx actually shows (tracking only; API-T06). A job is never
   * marked funded here: only a confirmed, canonical JobFunded with matching terms does that.
   */
  async function reconcileFundingSubmissions(): Promise<void> {
    const pending = await sql<{ job_row_id: string; tx_hash: Hex; job_id: string }[]>`
      SELECT f.job_row_id, f.tx_hash, j.job_id FROM funding_submissions f JOIN jobs j ON j.id = f.job_row_id
       WHERE f.observation IN ('PENDING', 'NOT_FOUND') LIMIT 100`;
    for (const f of pending) {
      const receipt = await client.getTransactionReceipt({ hash: f.tx_hash }).catch(() => null);
      let observation: string;
      if (!receipt) observation = "NOT_FOUND";
      else if (receipt.status !== "success") observation = "REVERTED";
      else {
        const funded = receipt.logs.some(
          (l) =>
            l.address.toLowerCase() === escrow &&
            l.topics[1]?.toLowerCase() === f.job_id &&
            l.topics[0] === JOB_FUNDED_TOPIC,
        );
        observation = funded ? "FUNDING_EVENT_SEEN" : "NO_FUNDING_EVENT";
      }
      await sql`UPDATE funding_submissions SET observation = ${observation}, checked_at = now()
                 WHERE job_row_id = ${f.job_row_id} AND tx_hash = ${f.tx_hash}`;
    }
  }

  return { scanOnce, catchUp, reconcileFundingSubmissions, projectJob };
}

const JOB_FUNDED_TOPIC = toEventSelector(
  jobEscrowAbi.find((x) => x.type === "event" && x.name === "JobFunded") as AbiEvent,
);

export type Indexer = ReturnType<typeof createIndexer>;
