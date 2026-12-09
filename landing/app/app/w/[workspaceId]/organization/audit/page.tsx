"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ApiView, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { useApi } from "@/lib/api";
import { utc } from "@/lib/format";

interface Event { id: string; actorId: string | null; action: string; decision: "ALLOW" | "DENY" | "INFO"; reason: string | null; subject: string | null; correlationId: string; metadata: unknown; occurredAt: string }

function Audit() {
  const { org, base } = useWorkspace();
  const sp = useSearchParams();
  const router = useRouter();
  const decision = sp.get("decision") ?? "";
  const cursor = sp.get("cursor") ?? "";
  const qs = new URLSearchParams({ limit: "50", ...(decision ? { decision } : {}), ...(cursor ? { cursor } : {}) });
  const ev = useApi<{ data: Event[]; nextCursor: string | null }>(`/v1/audit/events?${qs}`, org);
  const go = (p: Record<string, string>) => {
    const n = new URLSearchParams({ ...(decision ? { decision } : {}), ...p });
    for (const [k, v] of [...n.entries()]) if (!v) n.delete(k);
    router.push(`${base}/organization/audit${n.size ? `?${n}` : ""}`);
  };
  return (
    <div className="stack">
      <PageHeader title="Audit" sub="Append-only record of decisions the API made for this organization, oldest first. Correlation IDs match the request IDs shown on error messages." />
      <nav className="filter-chips" aria-label="Decision">
        {["", "ALLOW", "DENY", "INFO"].map((d) => <button key={d || "all"} type="button" className="filter-chip" aria-pressed={decision === d} onClick={() => go({ decision: d, cursor: "" })}>{d ? d.toLowerCase() : "all"}</button>)}
      </nav>
      <ApiView s={ev} what="audit events" isEmpty={(d) => d.data.length === 0} empty={<StateBlock title="No events" />}>
        {(d) => (
          <>
            <div className="table-wrap">
              <table className="dtable">
                <thead><tr><th scope="col">When (UTC)</th><th scope="col">Action</th><th scope="col">Decision</th><th scope="col">Subject</th><th scope="col">Actor</th><th scope="col">Details</th></tr></thead>
                <tbody>
                  {d.data.map((e) => (
                    <tr key={e.id}>
                      <td className="small">{utc(e.occurredAt)}</td>
                      <td className="mono-sm">{e.action}</td>
                      <td><StatusBadge status={e.decision === "DENY" ? "REJECTED" : e.decision === "ALLOW" ? "ACTIVE" : "INFO"}>{e.decision.toLowerCase()}</StatusBadge>{e.reason ? <div className="muted small">{e.reason}</div> : null}</td>
                      <td className="mono-sm" style={{ wordBreak: "break-all" }}>{e.subject ?? "—"}</td>
                      <td className="mono-sm">{e.actorId ?? "system"}</td>
                      <td><RawRecord value={{ correlationId: e.correlationId, metadata: e.metadata }} label="Show" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="row">
              {cursor && <button type="button" className="btn" onClick={() => go({ cursor: "" })}>First page</button>}
              {d.nextCursor && <button type="button" className="btn" onClick={() => go({ cursor: d.nextCursor ?? "" })}>Next page</button>}
            </div>
          </>
        )}
      </ApiView>
    </div>
  );
}

/** G07 */
export default function AuditPage() {
  return <Suspense fallback={<div className="skeleton" style={{ height: 40 }} />}><Audit /></Suspense>;
}
