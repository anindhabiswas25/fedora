"use client";

import { nextStep, type JobStatus } from "@/components/app/jobs";
import { ApiView } from "@/components/app/kit";
import { useMandates } from "@/components/app/hooks";
import { useWorkspace } from "@/components/app/shell";
import { ArrowIcon, PageHeader, StateBlock, StatusBadge, TestnetNotice } from "@/components/ui";
import { useApi } from "@/lib/api";
import { displayAmount, relative, shortHash } from "@/lib/format";

/** A04: what needs attention in this workspace, from live API reads only. */
export default function OverviewPage() {
  const { org, base, ws } = useWorkspace();
  const customer = ws.kind === "customer";
  const open = useApi<{ data: JobStatus[] }>("/v2/jobs?limit=10", org, 15000);
  const funding = useApi<{ data: { quoteId: string; totalBaseUnits: string; source: string }[] }>(customer ? "/v2/funding-requests" : null, org, 30000);
  const reviews = useApi<{ reviews: { reviewId: string; jobId: string; categoryId: string; reviewDeadline: number }[] }>("/v2/reviews?status=OPEN", org, 30000);
  const mandates = useMandates(customer ? org : "", "ACTIVE");
  const active = mandates.data?.data ?? [];
  const attention = (open.data?.data ?? []).filter((j) => !["COMPLETED", "REJECTED", "EXPIRED"].includes(j.status));

  return (
    <div className="stack">
      <PageHeader
        eyebrow={ws.name}
        title="Overview"
        sub="What needs you now. Everything here is read live from the Fedora API."
        actions={customer ? <a className="btn btn-primary" href={`${base}/request/new`}>New request <ArrowIcon /></a> : undefined}
      />
      <TestnetNotice />
      <div className="grid-3">
        <a className="card card-link metric" href={`${base}/jobs`}>
          <span className="m-label">Jobs in progress</span>
          <span className="m-value">{open.data ? attention.length : "—"}</span>
          <span className="m-note">of the 10 most recent</span>
        </a>
        {customer && (
          <a className="card card-link metric" href={`${base}/approvals`}>
            <span className="m-label">Quotes waiting for funding</span>
            <span className="m-value">{funding.data ? funding.data.data.length : "—"}</span>
            <span className="m-note">from schedules and workflows</span>
          </a>
        )}
        <a className="card card-link metric" href={`${base}/reviews`}>
          <span className="m-label">Reviews assigned to you</span>
          <span className="m-value">{reviews.data ? reviews.data.reviews.length : "—"}</span>
          <span className="m-note">open</span>
        </a>
      </div>

      <section className="stack">
        <h2 className="h3">Needs attention</h2>
        <ApiView s={open} what="jobs" isEmpty={() => attention.length === 0} empty={<StateBlock title="Nothing in progress" action={customer ? <a className="btn" href={`${base}/explore`}>Explore services</a> : undefined}>Jobs that are funded, delivered or waiting on a verdict show here.</StateBlock>}>
          {() => (
            <ul className="stack-sm" style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {attention.map((j) => (
                <li key={j.jobId}>
                  <a className="card card-link card-tight row-between" href={`${base}/jobs/${j.jobId}`}>
                    <span className="stack-sm">
                      <span className="mono-sm">{shortHash(j.jobId, 8, 6)}</span>
                      <span className="muted small">{nextStep(j)}</span>
                    </span>
                    <span className="row"><StatusBadge status={j.status} /><span className="muted small">{relative(j.updatedAt)}</span></span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </ApiView>
      </section>

      {customer && (
        <section className="stack">
          <h2 className="h3">Spending authority</h2>
          {active.length === 0 ? (
            <StateBlock title="No active mandate" action={<a className="btn" href={`${base}/mandates/new`}>Create a mandate</a>}>A mandate caps what can be spent from your vault. You need one before funding a job.</StateBlock>
          ) : (
            <div className="grid-2">
              {active.map((m) => (
                <a key={m.id} className="card card-link stack-sm" href={`${base}/mandates/${m.id}`}>
                  <span className="row-between"><span className="mono-sm">{m.id}</span><StatusBadge status={m.status} /></span>
                  <span className="small">Per job {displayAmount(m.perJobCap)} · daily {displayAmount(m.dailyCap)} · total {displayAmount(m.totalCap)} tUSD8</span>
                  <span className="muted small">Valid until {new Date(m.validUntil * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
                </a>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
