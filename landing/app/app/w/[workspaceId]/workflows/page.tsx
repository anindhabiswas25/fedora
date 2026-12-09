"use client";

import { PagedList } from "@/components/app/paged";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Notice, PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { relative } from "@/lib/format";

interface ScheduleRow { scheduleId: string; name: string; status: string; statusReason: string | null; runsCreated: number; maxRuns: number; reserved: string; maxTotal: string; createdAt: string }
interface RunRow { runId: string; workflowId: string; workflowName: string; status: string; statusReason: string | null; budget: string; reserved: string; updatedAt: string }
interface WorkflowRow { workflowId: string; name: string; definitionHash: string; steps: number; createdAt: string }

/** F01: schedules, workflow runs and workflow definitions of this workspace. */
export default function WorkflowsPage() {
  const { org, base } = useWorkspace();
  return (
    <div className="stack">
      <PageHeader title="Workflows and schedules" sub="A schedule requests the same quote on a cadence; a workflow chains approved service steps under one parent budget. Both stay inside your mandate, and each quote they obtain still needs a funding transaction." />
      <Notice tone="info">
        Creating a schedule or a workflow takes a full intent document, so it's done with the buyer SDK or the API (<a href="/docs/api" style={{ color: "var(--emerald-300)" }}>POST /v2/schedules, /v2/workflows</a>). Here you can follow, pause, resume, cancel and advance them. Quotes they obtain appear under <a href={`${base}/approvals`} style={{ color: "var(--emerald-300)" }}>Funding requests</a>.
      </Notice>
      <section className="stack">
        <h2 className="h3">Schedules</h2>
        <PagedList<ScheduleRow> path="/v2/schedules?limit=25" org={org} what="schedules" empty={<StateBlock title="No schedules" />}>
          {(rows) => (
            <div className="table-wrap">
              <table className="dtable">
                <thead><tr><th scope="col">Schedule</th><th scope="col">State</th><th scope="col">Runs</th><th scope="col" className="num">Reserved of budget</th><th scope="col">Created</th></tr></thead>
                <tbody>{rows.map((x) => (
                  <tr key={x.scheduleId}>
                    <td><a href={`${base}/workflows/schedules/${x.scheduleId}`}>{x.name}</a><br /><span className="muted small mono-sm">{x.scheduleId}</span></td>
                    <td><StatusBadge status={x.status} />{x.statusReason ? <div className="muted small">{x.statusReason}</div> : null}</td>
                    <td>{x.runsCreated} of {x.maxRuns}</td>
                    <td className="num"><Amount baseUnits={x.reserved} /> / <Amount baseUnits={x.maxTotal} /></td>
                    <td className="small muted">{relative(x.createdAt)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </PagedList>
      </section>
      <section className="stack">
        <h2 className="h3">Workflow runs</h2>
        <PagedList<RunRow> path="/v2/workflow-runs?limit=25" org={org} what="workflow runs" pollMs={30000} empty={<StateBlock title="No workflow runs" />}>
          {(rows) => (
            <div className="table-wrap">
              <table className="dtable">
                <thead><tr><th scope="col">Run</th><th scope="col">Workflow</th><th scope="col">State</th><th scope="col" className="num">Reserved of budget</th><th scope="col">Updated</th></tr></thead>
                <tbody>{rows.map((x) => (
                  <tr key={x.runId}>
                    <td><a className="mono-sm" href={`${base}/workflows/runs/${x.runId}`}>{x.runId}</a></td>
                    <td>{x.workflowName}</td>
                    <td><StatusBadge status={x.status} />{x.statusReason ? <div className="muted small">{x.statusReason}</div> : null}</td>
                    <td className="num"><Amount baseUnits={x.reserved} /> / <Amount baseUnits={x.budget} /></td>
                    <td className="small muted">{relative(x.updatedAt)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </PagedList>
      </section>
      <section className="stack">
        <h2 className="h3">Workflow definitions</h2>
        <PagedList<WorkflowRow> path="/v2/workflows?limit=25" org={org} what="workflows" empty={<StateBlock title="No workflows defined" />}>
          {(rows) => (
            <ul className="stack-sm" style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {rows.map((w) => (
                <li key={w.workflowId} className="card card-tight row-between">
                  <span><strong>{w.name}</strong> · {w.steps} step{w.steps === 1 ? "" : "s"}<br /><span className="mono-sm muted">{w.workflowId} · {w.definitionHash.slice(0, 19)}…</span></span>
                  <span className="small muted">{relative(w.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </PagedList>
        <p className="muted small" style={{ margin: 0 }}>Definitions are immutable: a change is a new workflow.</p>
      </section>
    </div>
  );
}
