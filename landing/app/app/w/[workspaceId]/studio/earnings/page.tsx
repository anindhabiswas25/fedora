"use client";

import { useEffect, useState } from "react";
import type { JobStatus, Receipt } from "@/components/app/jobs";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Notice, PageHeader, StateBlock, TestnetNotice, TxLink } from "@/components/ui";
import { api } from "@/lib/api";
import { shortHash } from "@/lib/format";

const LIMIT = 25;

/**
 * D11: earnings computed from the receipts of this provider's most recent accepted jobs. There is no earnings
 * endpoint, so this is a sum over real receipts, labelled with exactly what it covers.
 */
export default function EarningsPage() {
  const { org, base } = useWorkspace();
  const [rows, setRows] = useState<{ jobId: string; r: Receipt | null }[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    api<{ data: JobStatus[] }>(`/v2/jobs?status=COMPLETED&limit=${LIMIT}`, { org })
      .then((j) => Promise.all(j.data.map((x) => api<Receipt>(`/v2/jobs/${x.jobId}/receipt`, { org }).then((r) => ({ jobId: x.jobId, r })).catch(() => ({ jobId: x.jobId, r: null })))))
      .then((r) => live && setRows(r))
      .catch((e) => live && setError(e));
    return () => { live = false; };
  }, [org]);

  const worker = (r: Receipt) => r.claims.filter((c) => c.role.toLowerCase() === "worker" || c.role.toLowerCase() === "provider");
  let allocated = 0n;
  let paid = 0n;
  for (const x of rows ?? []) if (x.r) for (const c of worker(x.r)) { allocated += BigInt(c.allocated.baseUnits); if (c.paid) paid += BigInt(c.transferred.baseUnits); }

  return (
    <div className="stack">
      <PageHeader title="Earnings" sub={`Summed from the receipts of your ${LIMIT} most recent accepted jobs. Claims are pull-based: an allocation is yours once settled, and leaves the escrow when it's claimed.`} />
      <TestnetNotice />
      {error ? <Notice tone="bad">Couldn't read your jobs.</Notice> : !rows ? <div className="skeleton" style={{ height: 80 }} /> : rows.length === 0 ? (
        <StateBlock title="No accepted jobs yet">Earnings appear after an evaluator accepts a delivery.</StateBlock>
      ) : (
        <>
          <div className="grid-3">
            <div className="card metric"><span className="m-label">Allocated to you</span><span className="m-value"><Amount baseUnits={allocated} /></span><span className="m-note">{rows.length} jobs</span></div>
            <div className="card metric"><span className="m-label">Claimed</span><span className="m-value"><Amount baseUnits={paid} /></span><span className="m-note">transferred on chain</span></div>
            <div className="card metric"><span className="m-label">Still claimable</span><span className="m-value"><Amount baseUnits={allocated - paid} /></span><span className="m-note">claim with the provider SDK or CLI</span></div>
          </div>
          <div className="table-wrap">
            <table className="dtable">
              <thead><tr><th scope="col">Job</th><th scope="col" className="num">Allocated</th><th scope="col">State</th><th scope="col">Claim</th></tr></thead>
              <tbody>
                {rows.map((x) => x.r ? worker(x.r).map((c) => (
                  <tr key={`${x.jobId}-${c.beneficiary}`}>
                    <td><a className="mono-sm" href={`${base}/jobs/${x.jobId}?tab=payments`}>{shortHash(x.jobId, 8, 6)}</a></td>
                    <td className="num"><Amount baseUnits={c.allocated.baseUnits} /></td>
                    <td>{c.paid ? "Claimed" : "Claimable"}</td>
                    <td><TxLink hash={c.claimTx} /></td>
                  </tr>
                )) : <tr key={x.jobId}><td className="mono-sm">{shortHash(x.jobId, 8, 6)}</td><td colSpan={3} className="muted small">Receipt unavailable</td></tr>)}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
