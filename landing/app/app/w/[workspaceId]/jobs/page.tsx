"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { ArrowIcon, PageHeader, StateBlock, StatusBadge, TxLink } from "@/components/ui";
import { useApi } from "@/lib/api";
import { type JobStatus, nextStep } from "@/components/app/jobs";
import { relative, shortHash, utc } from "@/lib/format";

const STATUSES = ["", "FUNDING_PENDING", "FUNDED", "SUBMITTED", "COMPLETED", "REJECTED", "EXPIRED"] as const;

function Jobs() {
  const { org, base } = useWorkspace();
  const sp = useSearchParams();
  const router = useRouter();
  const status = sp.get("status") ?? "";
  const cursor = sp.get("cursor") ?? "";
  const qs = new URLSearchParams({ limit: "25", ...(status ? { status } : {}), ...(cursor ? { cursor } : {}) });
  const jobs = useApi<{ data: JobStatus[]; nextCursor: string | null }>(`/v2/jobs?${qs}`, org, 15000);
  const [find, setFind] = useState("");

  const go = (p: Record<string, string>) => {
    const n = new URLSearchParams({ ...(status ? { status } : {}), ...p });
    for (const [k, v] of [...n.entries()]) if (!v) n.delete(k);
    router.push(`${base}/jobs${n.size ? `?${n}` : ""}`);
  };

  return (
    <div>
      <PageHeader title="Jobs" sub="Every job this workspace bought or delivered, across categories. States come from confirmed chain events, refreshed every 15 seconds." actions={<a className="btn btn-primary" href={`${base}/request/new`}>New request <ArrowIcon /></a>} />
      <div className="row-between" style={{ marginBottom: 16 }}>
        <nav className="filter-chips" aria-label="Filter by status">
          {STATUSES.map((s) => (
            <button key={s || "all"} type="button" className="filter-chip" aria-pressed={status === s} onClick={() => go({ status: s, cursor: "" })}>
              {s ? s.replace(/_/g, " ").toLowerCase() : "all"}
            </button>
          ))}
        </nav>
        <form className="search-bar" onSubmit={(e) => { e.preventDefault(); if (/^0x[0-9a-fA-F]{64}$/.test(find.trim())) router.push(`${base}/jobs/${find.trim().toLowerCase()}`); }}>
          <label htmlFor="find-job" className="sr-only">Open a job by ID</label>
          <input id="find-job" className="input mono-sm" placeholder="Open job 0x…" value={find} onChange={(e) => setFind(e.target.value)} style={{ minWidth: 260 }} />
          <button className="btn" type="submit">Open</button>
        </form>
      </div>
      <ApiView
        s={jobs}
        what="jobs"
        isEmpty={(d) => d.data.length === 0}
        empty={
          <StateBlock title={status ? "No jobs in this state" : "No jobs yet"} action={<div className="row"><a className="btn btn-primary" href={`${base}/request/new`}>New request</a><a className="btn" href={`${base}/explore`}>Explore services</a></div>}>
            {status ? "Clear the filter to see all jobs." : "Jobs appear here once a quote is funded."}
          </StateBlock>
        }
      >
        {(d) => (
          <>
            <div className="table-wrap">
              <table className="dtable">
                <caption className="sr-only">Jobs</caption>
                <thead><tr><th scope="col">Job</th><th scope="col">State</th><th scope="col">Next</th><th scope="col">Funding</th><th scope="col">Updated</th></tr></thead>
                <tbody>
                  {d.data.map((j) => (
                    <tr key={j.jobId} className="clickable">
                      <td><a href={`${base}/jobs/${j.jobId}`} className="mono-sm">{shortHash(j.jobId, 8, 6)}</a></td>
                      <td><StatusBadge status={j.status} /></td>
                      <td className="muted small" style={{ maxWidth: 360 }}>{nextStep(j)}</td>
                      <td><TxLink hash={j.chain.fundedTx} /></td>
                      <td className="muted small" title={utc(j.updatedAt)}>{relative(j.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row" style={{ marginTop: 16 }}>
              {cursor && <button type="button" className="btn" onClick={() => go({ cursor: "" })}>First page</button>}
              {d.nextCursor && <button type="button" className="btn" onClick={() => go({ cursor: d.nextCursor ?? "" })}>Next page</button>}
            </div>
          </>
        )}
      </ApiView>
    </div>
  );
}

/** B05 (buyer) and D09 (provider): the same list, the API returns jobs where this org is buyer or provider. */
export default function JobsPage() {
  return (
    <Suspense fallback={<div className="skeleton" style={{ height: 40 }} />}>
      <Jobs />
    </Suspense>
  );
}
