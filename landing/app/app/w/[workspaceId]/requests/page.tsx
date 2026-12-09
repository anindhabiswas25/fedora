"use client";

import { useState } from "react";
import { PagedList } from "@/components/app/paged";
import { useWorkspace } from "@/components/app/shell";
import { Amount, ArrowIcon, PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { relative, shortHash, utc } from "@/lib/format";

interface QuoteRow {
  quoteId: string; status: string; categoryId: string; capability: string; jobId: string;
  totals: { total: string }; quoteExpiry: number; createdAt: string;
}
const FILTERS = ["", "PENDING_SIGNATURE", "SIGNED", "EXPIRED", "DECLINED"] as const;

/** B03 index: the workspace's quotes (GET /v2/quotes), newest first. */
export default function RequestsPage() {
  const { org, base } = useWorkspace();
  const [status, setStatus] = useState<(typeof FILTERS)[number]>("");
  return (
    <div className="stack">
      <PageHeader title="Quotes" sub="Fixed quotes requested by this workspace, by people and agents alike. A quote reserves nothing until it's authorized and funded." actions={<a className="btn btn-primary" href={`${base}/request/new`}>New request <ArrowIcon /></a>} />
      <nav className="filter-chips" aria-label="Quote state">
        {FILTERS.map((f) => <button key={f || "all"} type="button" className="filter-chip" aria-pressed={status === f} onClick={() => setStatus(f)}>{f ? f.replace(/_/g, " ").toLowerCase() : "all"}</button>)}
      </nav>
      <PagedList<QuoteRow>
        path={`/v2/quotes?limit=25${status ? `&status=${status}` : ""}`}
        org={org}
        what="quotes"
        pollMs={20000}
        empty={<StateBlock title={status ? "No quotes in this state" : "No quotes yet"} action={<a className="btn" href={`${base}/request/new`}>New request</a>} />}
      >
        {(rows) => (
          <div className="table-wrap">
            <table className="dtable">
              <caption className="sr-only">Quotes</caption>
              <thead><tr><th scope="col">Quote</th><th scope="col">Category</th><th scope="col">State</th><th scope="col" className="num">Total</th><th scope="col">Expires</th><th scope="col">Requested</th></tr></thead>
              <tbody>
                {rows.map((q) => (
                  <tr key={q.quoteId}>
                    <td><a className="mono-sm" href={`${base}/requests/${q.quoteId}`}>{q.quoteId}</a><br /><span className="muted small mono-sm">job {shortHash(q.jobId, 8, 4)}</span></td>
                    <td><span className="mono-sm">{q.categoryId}</span><br /><span className="muted small">{q.capability}</span></td>
                    <td><StatusBadge status={q.status} /></td>
                    <td className="num"><Amount baseUnits={q.totals.total} /></td>
                    <td className="small" title={utc(q.quoteExpiry)}>{relative(q.quoteExpiry)}</td>
                    <td className="small muted">{relative(q.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PagedList>
    </div>
  );
}
