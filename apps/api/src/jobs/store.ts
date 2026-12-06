import { newId } from "@fedora/domain";
import type { Agreement, AnyAgreement } from "@fedora/schemas";
import type { Db } from "../db.ts";

/**
 * Job rows (PRD §23). A job row exists for a quote once someone reported a funding transaction or the
 * indexer saw a JobFunded event for the quote's jobId. Either way the row starts as FUNDING_PENDING;
 * only the indexer, from canonical confirmed events, moves it on.
 */
export interface JobRow {
  id: string;
  org_id: string;
  provider_org_id: string;
  quote_id: string;
  chain_id: number;
  job_id: string;
  terms_hash: string;
  status: "FUNDING_PENDING" | "FUNDED" | "SUBMITTED" | "COMPLETED" | "REJECTED" | "EXPIRED";
  dispatch: "NOT_DISPATCHED" | "DISPATCHED" | "STOPPED";
  funded_tx: string | null;
  funded_block: string | null;
  funded_at: string | null;
  evidence_hash: string | null;
  evidence_tx: string | null;
  final_tx: string | null;
  final_at: string | null;
  reason_hash: string | null;
  delivery_deadline: string;
  review_deadline: string;
  terms_mismatch: boolean;
  row_version: number;
  created_at: Date;
  updated_at: Date;
}

export const JOB_COLUMNS =
  "id, org_id, provider_org_id, quote_id, chain_id, job_id, terms_hash, status, dispatch, funded_tx, " +
  "funded_block::text, funded_at::text, evidence_hash, evidence_tx, final_tx, final_at::text, reason_hash, " +
  "delivery_deadline::text, review_deadline::text, terms_mismatch, row_version, created_at, updated_at";

/**
 * Returns the job row for a quote's on-chain jobId, creating it from the quote if needed. Returns null if
 * no quote of this platform carries that jobId (someone else's job on the shared escrow).
 */
export async function ensureJobRow(db: Db, chainJobId: string): Promise<JobRow | null> {
  const id = chainJobId.toLowerCase();
  const [existing] = await db<
    JobRow[]
  >`SELECT ${db.unsafe(JOB_COLUMNS)} FROM jobs WHERE job_id = ${id}`;
  if (existing) return existing;
  const [q] = await db<
    {
      id: string;
      org_id: string;
      provider_org_id: string;
      job_id: string;
      terms_hash: string;
      agreement: Agreement;
    }[]
  >`SELECT id, org_id, provider_org_id, job_id, terms_hash, agreement FROM quotes WHERE job_id = ${id}`;
  if (!q) return null;
  await db`INSERT INTO jobs (id, org_id, provider_org_id, quote_id, chain_id, job_id, terms_hash, status,
                             delivery_deadline, review_deadline)
           VALUES (${newId("job")}, ${q.org_id}, ${q.provider_org_id}, ${q.id}, ${q.agreement.chainId},
                   ${q.job_id}, ${q.terms_hash}, 'FUNDING_PENDING', ${q.agreement.deliveryDeadline},
                   ${q.agreement.reviewDeadline})
           ON CONFLICT (job_id) DO NOTHING`;
  const [row] = await db<JobRow[]>`SELECT ${db.unsafe(JOB_COLUMNS)} FROM jobs WHERE job_id = ${id}`;
  return row ?? null;
}

/** The agreement snapshot a job was funded under. */
export async function jobAgreement(db: Db, jobRowId: string): Promise<Agreement> {
  const [r] = await db<{ agreement: Agreement }[]>`
    SELECT q.agreement FROM jobs j JOIN quotes q ON q.id = j.quote_id WHERE j.id = ${jobRowId}`;
  if (!r) throw new Error(`job ${jobRowId} has no quote`);
  return r.agreement;
}

/** The agreement snapshot of any job, v1 or v2 (ADR-010 §2: the money path reads only shared fields). */
export async function jobAgreementAny(db: Db, jobRowId: string): Promise<AnyAgreement> {
  const [r] = await db<{ agreement: AnyAgreement }[]>`
    SELECT q.agreement FROM jobs j JOIN quotes q ON q.id = j.quote_id WHERE j.id = ${jobRowId}`;
  if (!r) throw new Error(`job ${jobRowId} has no quote`);
  return r.agreement;
}
