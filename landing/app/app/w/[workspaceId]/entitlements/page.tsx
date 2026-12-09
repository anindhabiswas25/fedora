"use client";

import { useState } from "react";
import { PagedList } from "@/components/app/paged";
import { useWorkspace } from "@/components/app/shell";
import { PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { utc } from "@/lib/format";

interface LeaseRow { leaseId: string; status: string; side: "provider" | "buyer"; providerOrgId: string; buyerOrgId: string; serviceVersionId: string; startAt: number; endAt: number; totalUnits: number; maxConcurrent: number }

/** F05: leases (capacity a provider reserves for one buyer). Every job under a lease is still escrowed. */
export default function LeasesPage() {
  const { org, base, ws } = useWorkspace();
  const [status, setStatus] = useState("");
  return (
    <div className="stack">
      <PageHeader title="Leases" sub={ws.kind === "provider" ? "Capacity you've offered to specific buyers. A lease meters and limits access; every job is still paid as a fixed-price escrow job." : "Capacity providers have offered to this workspace. Accepting a lease reserves units; it doesn't prepay anything."} />
      <nav className="filter-chips" aria-label="Lease state">
        {["", "OFFERED", "ACTIVE", "DECLINED", "REVOKED"].map((f) => <button key={f || "all"} type="button" className="filter-chip" aria-pressed={status === f} onClick={() => setStatus(f)}>{f ? f.toLowerCase() : "all"}</button>)}
      </nav>
      <PagedList<LeaseRow> path={`/v2/leases?limit=25${status ? `&status=${status}` : ""}`} org={org} what="leases" empty={<StateBlock title="No leases" />}>
        {(rows) => (
          <div className="table-wrap">
            <table className="dtable">
              <thead><tr><th scope="col">Lease</th><th scope="col">You are</th><th scope="col">Other party</th><th scope="col">State</th><th scope="col">Window</th><th scope="col" className="num">Units</th></tr></thead>
              <tbody>{rows.map((l) => (
                <tr key={l.leaseId}>
                  <td><a className="mono-sm" href={`${base}/entitlements/${l.leaseId}`}>{l.leaseId}</a><br /><span className="muted small mono-sm">{l.serviceVersionId}</span></td>
                  <td>{l.side}</td>
                  <td className="mono-sm">{l.side === "provider" ? l.buyerOrgId : l.providerOrgId}</td>
                  <td><StatusBadge status={l.status} /></td>
                  <td className="small">{utc(l.startAt)} to {utc(l.endAt)}</td>
                  <td className="num">{l.totalUnits} ({l.maxConcurrent} at once)</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </PagedList>
    </div>
  );
}
