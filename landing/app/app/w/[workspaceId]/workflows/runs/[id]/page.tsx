"use client";

import { use } from "react";
import { ActionButton } from "@/components/app/action";
import { ApiView, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Crumbs, KV, PageHeader, StatusBadge } from "@/components/ui";
import { useApi } from "@/lib/api";
import { shortHash } from "@/lib/format";

interface Run {
  runId: string; workflowId: string; status: string; statusReason: string | null; budget: string; reserved: string;
  steps: { stepId: string; status: string; attempt: number; reserved: string; quoteId: string | null; jobId: string | null; jobStatus: string | null; reason: string | null }[];
}

export default function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { org, base } = useWorkspace();
  const r = useApi<Run>(`/v2/workflow-runs/${encodeURIComponent(id)}`, org, 20000);
  return (
    <div>
      <Crumbs items={[{ href: `${base}/workflows`, label: "Workflows and schedules" }, { label: id }]} />
      <ApiView s={r} what="this workflow run">
        {(d) => (
          <div className="stack">
            <PageHeader title="Workflow run" sub={<span className="mono-sm">{d.runId} · workflow {d.workflowId}</span>} actions={<StatusBadge status={d.status} />} />
            <KV rows={[
              ["Budget", <Amount key="b" baseUnits={d.budget} />],
              ["Reserved", <Amount key="r" baseUnits={d.reserved} />],
              ...(d.statusReason ? [["Reason", d.statusReason] as [string, string]] : []),
            ]} />
            {d.status === "RUNNING" && <div><ActionButton path={`/v2/workflow-runs/${id}/advance`} org={org} label="Advance" tone="btn-primary" onDone={r.reload} /></div>}
            <p className="muted small" style={{ margin: 0 }}>Advancing settles finished steps and requests quotes for steps whose inputs are ready. A step that fails after an earlier paid step does not undo that payment.</p>
            <ol className="steps">
              {d.steps.map((s, i) => (
                <li key={s.stepId} data-state={s.status === "SETTLED" || s.status === "COMPLETED" ? "done" : s.status === "FAILED" ? "failed" : s.quoteId ? "current" : undefined}>
                  <span className="dotn" aria-hidden="true">{i + 1}</span>
                  <div className="st-title">{s.stepId} · <StatusBadge status={s.status} /></div>
                  <div className="st-body small">
                    Attempt {s.attempt} · reserved <Amount baseUnits={s.reserved} />
                    {s.quoteId && <> · <a className="mono-sm" href={`${base}/requests/${s.quoteId}`}>{s.quoteId}</a></>}
                    {s.jobId && <> · job <a className="mono-sm" href={`${base}/jobs/${s.jobId}`}>{shortHash(s.jobId, 8, 4)}</a>{s.jobStatus ? ` (${s.jobStatus.toLowerCase()})` : ""}</>}
                    {s.reason && <> · <span className="muted">{s.reason}</span></>}
                  </div>
                </li>
              ))}
            </ol>
            <RawRecord value={d} />
          </div>
        )}
      </ApiView>
    </div>
  );
}
