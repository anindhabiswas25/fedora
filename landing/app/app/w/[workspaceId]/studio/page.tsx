"use client";

import { nextStep, type JobStatus } from "@/components/app/jobs";
import { ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { useApi } from "@/lib/api";
import { relative, shortHash } from "@/lib/format";

/** D01: what the provider must do now: sign quotes, deliver funded jobs. */
export default function StudioPage() {
  const { org, base, ws } = useWorkspace();
  const provider = ws.kind === "provider";
  const quotes = useApi<{ data: unknown[] }>(provider ? "/v2/provider/quotes?limit=50" : null, org, 15000);
  const jobs = useApi<{ data: JobStatus[] }>(provider ? "/v2/jobs?status=FUNDED&limit=25" : null, org, 15000);
  if (!provider) return <StateBlock title="Studio is for provider workspaces" action={<a className="btn" href="/onboarding">Create a provider organization</a>}>This is a {ws.kind} workspace.</StateBlock>;
  return (
    <div className="stack">
      <PageHeader eyebrow={ws.name} title="Studio" sub="Your services, quotes to sign, and jobs to deliver. Read live from the API." />
      <div className="grid-3">
        <a className="card card-link metric" href={`${base}/studio/quotes`}><span className="m-label">Quotes waiting for your signature</span><span className="m-value">{quotes.data ? quotes.data.data.length : "—"}</span><span className="m-note">unexpired</span></a>
        <a className="card card-link metric" href={`${base}/jobs?status=FUNDED`}><span className="m-label">Funded jobs to deliver</span><span className="m-value">{jobs.data ? jobs.data.data.length : "—"}</span><span className="m-note">up to 25 shown</span></a>
        <a className="card card-link metric" href={`${base}/studio/services`}><span className="m-label">Services</span><span className="m-value">→</span><span className="m-note">create, qualify, publish</span></a>
      </div>
      <section className="stack">
        <h2 className="h3">Funded, waiting for delivery</h2>
        <ApiView s={jobs} what="jobs" isEmpty={(d) => d.data.length === 0} empty={<StateBlock title="Nothing to deliver">Your worker leases funded jobs through the provider SDK; they show here until delivered.</StateBlock>}>
          {(d) => (
            <ul className="stack-sm" style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {d.data.map((j) => (
                <li key={j.jobId}><a className="card card-link card-tight row-between" href={`${base}/jobs/${j.jobId}`}><span className="stack-sm"><span className="mono-sm">{shortHash(j.jobId, 8, 6)}</span><span className="muted small">{nextStep(j)}</span></span><span className="row"><StatusBadge status={j.status} /><span className="muted small">{relative(j.updatedAt)}</span></span></a></li>
              ))}
            </ul>
          )}
        </ApiView>
      </section>
      <p className="muted small" style={{ margin: 0 }}>Delivery happens from your worker with the provider SDK (lease, ack, upload artifacts, deliver); the browser never runs provider code. See the <a href="/docs/provider-guide" style={{ color: "var(--emerald-300)" }}>provider guide</a>.</p>
    </div>
  );
}
