import { audit } from "@fedora/api/audit";
import type { Sql } from "@fedora/api/db";
import { jobEscrowAbi } from "@fedora/qday";
import { annotate, count, withSpan } from "@fedora/telemetry";
import {
  type Account,
  type Address,
  type Chain,
  createWalletClient,
  defineChain,
  type Hex,
  http,
  type PublicClient,
} from "viem";

/**
 * Deadline keeper and relayer (PRD §13 SC-04, §23). Permissionless calls only; it holds no special rights:
 *
 *   settle   relays an evaluator-signed ACCEPT/REJECT (it cannot change amounts or the decision)
 *   expire   once the chain's block time reaches the applicable deadline
 *   claim    pays out every credited, unpaid beneficiary (the transfer goes only to that beneficiary)
 *
 * Every action re-reads chain state and simulates first, so a crash after sending, a duplicate tick or a
 * second keeper leads to a skipped call rather than a blind retry. Sent transactions are recorded and
 * reconciled by receipt. The indexer, not the keeper, updates job state from the resulting events.
 */
export interface KeeperOptions {
  sql: Sql;
  client: PublicClient;
  account: Account;
  rpcUrl: string;
  chainId: number;
  escrow: Address;
  log?: (msg: string, data?: Record<string, unknown>) => void;
  receiptTimeoutMs?: number;
}

const STATUS = ["NONE", "FUNDED", "SUBMITTED", "COMPLETED", "REJECTED", "EXPIRED"] as const;

export function createKeeper(opts: KeeperOptions) {
  const { sql, client, escrow } = opts;
  const log = opts.log ?? (() => {});
  const chain: Chain = defineChain({
    id: opts.chainId,
    name: `chain-${opts.chainId}`,
    nativeCurrency: { name: "native", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [opts.rpcUrl] } },
  });
  const wallet = createWalletClient({ account: opts.account, chain, transport: http(opts.rpcUrl) });

  const onChain = async (jobId: Hex) => {
    const j = await client.readContract({
      address: escrow,
      abi: jobEscrowAbi,
      functionName: "getJob",
      args: [jobId],
    });
    return { ...j, statusName: STATUS[Number(j.status)] ?? "NONE" };
  };

  async function send(
    jobRowId: string,
    action: "settle" | "expire" | "claim",
    call: { functionName: "settle" | "expire" | "claim"; args: readonly unknown[] },
    beneficiary: string | null = null,
  ): Promise<Hex | null> {
    return withSpan(
      `keeper.${action}`,
      {
        "fedora.job_row_id": jobRowId,
        "fedora.job_id": call.args[0] as string,
        "fedora.tx_action": action,
      },
      () => sendUntraced(jobRowId, action, call, beneficiary),
    );
  }

  async function sendUntraced(
    jobRowId: string,
    action: "settle" | "expire" | "claim",
    call: { functionName: "settle" | "expire" | "claim"; args: readonly unknown[] },
    beneficiary: string | null,
  ): Promise<Hex | null> {
    try {
      const { request } = await client.simulateContract({
        address: escrow,
        abi: jobEscrowAbi,
        functionName: call.functionName,
        args: call.args,
        account: opts.account,
      } as never);
      const hash = await wallet.writeContract(request as never);
      annotate({ "fedora.tx_hash": hash });
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO keeper_txs (job_row_id, action, beneficiary, tx_hash, status)
        VALUES (${jobRowId}, ${action}, ${beneficiary}, ${hash.toLowerCase()}, 'SENT') RETURNING id::text`;
      const receipt = await client.waitForTransactionReceipt({
        hash,
        timeout: opts.receiptTimeoutMs ?? 60_000,
      });
      await sql`UPDATE keeper_txs SET status = ${receipt.status === "success" ? "MINED" : "REVERTED"}, updated_at = now()
                 WHERE id = ${row!.id}`;
      annotate({ "fedora.status": receipt.status });
      if (receipt.status !== "success")
        count("fedora.keeper.tx_failures", { "fedora.tx_action": action });
      else if (action === "claim") count("fedora.claims.paid");
      log(`${action} sent`, { jobRowId, hash, status: receipt.status });
      return hash;
    } catch (e) {
      // Simulation failures mean the chain state does not allow the call (already done, not yet due).
      annotate({ "fedora.status": "SKIPPED", "fedora.reason": (e as Error).name });
      log(`${action} skipped`, { jobRowId, reason: (e as Error).name });
      return null;
    }
  }

  /** Reconciles transactions sent by an earlier (possibly crashed) tick. */
  async function reconcileSent(): Promise<void> {
    const rows = await sql<{ id: string; tx_hash: Hex }[]>`
      SELECT id::text, tx_hash FROM keeper_txs WHERE status = 'SENT' AND created_at < now() - interval '5 seconds'`;
    for (const r of rows) {
      const receipt = await client.getTransactionReceipt({ hash: r.tx_hash }).catch(() => null);
      if (!receipt) continue;
      await sql`UPDATE keeper_txs SET status = ${receipt.status === "success" ? "MINED" : "REVERTED"},
                                      updated_at = now() WHERE id = ${r.id}`;
    }
  }

  async function relaySettlements(): Promise<number> {
    const now = (await client.getBlock()).timestamp;
    const rows = await sql<
      {
        job_row_id: string;
        job_id: Hex;
        evidence_hash: Hex;
        decision: "ACCEPT" | "REJECT";
        reason_hash: Hex;
        valid_until: string;
        signature: Hex;
      }[]
    >`SELECT DISTINCT ON (e.job_row_id) e.job_row_id, j.job_id, e.evidence_hash, e.decision, e.reason_hash,
             e.valid_until::text, e.signature
        FROM evaluations e JOIN jobs j ON j.id = e.job_row_id
       WHERE j.status = 'SUBMITTED' AND e.decision <> 'INCONCLUSIVE' AND e.evidence_hash = j.evidence_hash
       ORDER BY e.job_row_id, e.run_no DESC`;
    let n = 0;
    for (const r of rows) {
      if (BigInt(r.valid_until) <= now) continue;
      if ((await onChain(r.job_id)).statusName !== "SUBMITTED") continue;
      const verdict = {
        jobId: r.job_id,
        evidenceHash: r.evidence_hash,
        decision: r.decision === "ACCEPT" ? 1 : 2,
        reasonHash: r.reason_hash,
        validUntil: BigInt(r.valid_until),
      };
      if (
        await send(r.job_row_id, "settle", {
          functionName: "settle",
          args: [r.job_id, verdict, r.signature],
        })
      )
        n++;
    }
    return n;
  }

  async function expireOverdue(): Promise<number> {
    const now = (await client.getBlock()).timestamp;
    const rows = await sql<{ id: string; job_id: Hex; org_id: string; status: string }[]>`
      SELECT id, job_id, org_id, status FROM jobs
       WHERE (status = 'FUNDED' AND delivery_deadline <= ${now.toString()})
          OR (status = 'SUBMITTED' AND review_deadline <= ${now.toString()})`;
    let n = 0;
    for (const r of rows) {
      const j = await onChain(r.job_id);
      const due =
        (j.statusName === "FUNDED" && BigInt(j.deliveryDeadline) <= now) ||
        (j.statusName === "SUBMITTED" && BigInt(j.reviewDeadline) <= now);
      if (!due) continue;
      const hash = await send(r.id, "expire", { functionName: "expire", args: [r.job_id] });
      if (hash) {
        n++;
        await audit(sql, {
          orgId: r.org_id,
          actorId: null,
          action: "job.expire_sent",
          decision: "INFO",
          reason:
            r.status === "FUNDED" ? "NO_DELIVERY_BEFORE_DEADLINE" : "NO_VERDICT_BEFORE_DEADLINE",
          subject: r.job_id,
          correlationId: `keeper:${hash}`,
        });
      }
    }
    return n;
  }

  async function payClaims(): Promise<number> {
    const rows = await sql<{ job_row_id: string; job_id: Hex; beneficiary: Address }[]>`
      SELECT c.job_row_id, j.job_id, c.beneficiary FROM claims c JOIN jobs j ON j.id = c.job_row_id
       WHERE c.credited > c.paid`;
    let n = 0;
    for (const r of rows) {
      const owed = await client.readContract({
        address: escrow,
        abi: jobEscrowAbi,
        functionName: "claimable",
        args: [r.job_id, r.beneficiary],
      });
      if (owed === 0n) continue;
      if (
        await send(
          r.job_row_id,
          "claim",
          { functionName: "claim", args: [r.job_id, r.beneficiary] },
          r.beneficiary,
        )
      )
        n++;
    }
    return n;
  }

  async function tick() {
    await reconcileSent();
    const settled = await relaySettlements();
    const expired = await expireOverdue();
    const claimed = await payClaims();
    return { settled, expired, claimed };
  }

  return { tick, relaySettlements, expireOverdue, payClaims, reconcileSent };
}

export type Keeper = ReturnType<typeof createKeeper>;
