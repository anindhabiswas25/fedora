"use client";

import { use } from "react";
import { ActionButton } from "@/components/app/action";
import { ApiView, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Crumbs, KV, PageHeader, StatusBadge } from "@/components/ui";
import { useApi } from "@/lib/api";
import { shortHash, utc } from "@/lib/format";

interface Schedule {
  scheduleId: string; name: string; status: string; statusReason: string | null; cadence: unknown; missedRunPolicy: string;
  runsCreated: number; maxRuns: number; reserved: string; maxTotal: string;
  runs: { runId: string; plannedAt: number; status: string; quoteId: string | null; jobId: string | null; reason: string | null }[];
}

export default function SchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { org, base } = useWorkspace();
  const s = useApi<Schedule>(`/v2/schedules/${encodeURIComponent(id)}`, org, 30000);
  const p = `/v2/schedules/${id}`;
  return (
    <div>
      <Crumbs items={[{ href: `${base}/workflows`, label: "Workflows and schedules" }, { label: id }]} />
      <ApiView s={s} what="this schedule">
        {(d) => (
          <div className="stack">
            <PageHeader title={d.name} sub={<span className="mono-sm">{d.scheduleId}</span>} actions={<StatusBadge status={d.status} />} />
            <KV rows={[
              ["Cadence", <span key="c" className="mono-sm">{JSON.stringify(d.cadence)}</span>],
              ["Missed runs", d.missedRunPolicy],
              ["Runs", `${d.runsCreated} of ${d.maxRuns}`],
              ["Reserved so far", <Amount key="r" baseUnits={d.reserved} />],
              ["Budget", <Amount key="b" baseUnits={d.maxTotal} />],
              ...(d.statusReason ? [["Reason", d.statusReason] as [string, string]] : []),
            ]} />
            <div className="row">
              {d.status === "ACTIVE" && <ActionButton path={`${p}/tick`} org={org} label="Create due runs now" onDone={s.reload} />}
              {d.status === "ACTIVE" && <ActionButton path={`${p}/pause`} org={org} label="Pause" onDone={s.reload} />}
              {d.status === "PAUSED" && <ActionButton path={`${p}/resume`} org={org} label="Resume" tone="btn-primary" onDone={s.reload} />}
              {d.status !== "CANCELLED" && <ActionButton path={`${p}/cancel`} org={org} label="Cancel schedule" tone="btn-danger" confirm="Cancel this schedule? It won't create or fund further runs." onDone={s.reload} />}
            </div>
            <div className="table-wrap">
              <table className="dtable">
                <thead><tr><th scope="col">Planned</th><th scope="col">State</th><th scope="col">Quote</th><th scope="col">Job</th><th scope="col">Reason</th></tr></thead>
                <tbody>
                  {d.runs.map((r) => (
                    <tr key={r.runId}>
                      <td className="small">{utc(r.plannedAt)}</td>
                      <td><StatusBadge status={r.status} /></td>
                      <td>{r.quoteId ? <a className="mono-sm" href={`${base}/requests/${r.quoteId}`}>{r.quoteId}</a> : "—"}</td>
                      <td>{r.jobId ? <a className="mono-sm" href={`${base}/jobs/${r.jobId}`}>{shortHash(r.jobId, 8, 4)}</a> : "—"}</td>
                      <td className="muted small">{r.reason ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <RawRecord value={d} />
          </div>
        )}
      </ApiView>
    </div>
  );
}
