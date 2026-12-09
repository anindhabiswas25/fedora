"use client";

import { Suspense, use } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { type ArtifactList, type JobStatus, nextStep, type Receipt } from "@/components/app/jobs";
import { ApiView, ErrorState, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { AddressLink, Amount, Crumbs, Hash, KV, Notice, PageHeader, StateBlock, StatusBadge, TestnetNotice, TxLink } from "@/components/ui";
import { useApi } from "@/lib/api";
import { relative, shortHash, utc } from "@/lib/format";

const TABS = ["overview", "activity", "deliverables", "evaluation", "payments", "agreement"] as const;
type Tab = (typeof TABS)[number];

interface QuoteLite {
  quoteId: string;
  categoryId: string;
  capability: string;
  serviceVersionId: string;
  profile: { id: string; version: string; hash: string };
  agreement: Record<string, unknown>;
  totals: { provider: string; evaluator: string; platform: string; total: string };
}

function Axis({ label, value, note }: { label: string; value: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="card card-tight stack-sm">
      <span className="muted small">{label}</span>
      <span>{value}</span>
      {note && <span className="muted small">{note}</span>}
    </div>
  );
}

function outcomeText(o: Receipt["outcome"]["subjectOutcome"]): string {
  if (typeof o === "string") return o.replace(/_/g, " ").toLowerCase();
  return "Recorded (see the structured outcome below)";
}

function Overview({ j, r }: { j: JobStatus; r: Receipt | null }) {
  const now = Date.now() / 1000;
  return (
    <div className="stack">
      <div className="notice info" role="status" aria-live="polite">
        <div><strong>Next:</strong> {nextStep(j, now)}</div>
      </div>
      {j.note && <Notice tone="info">{j.note}</Notice>}
      <div className="grid-4">
        <Axis label="Commercial state" value={<StatusBadge status={j.status} />} />
        <Axis label="Work" value={j.latestAttempt ? `Attempt ${j.latestAttempt.attemptNo}: ${j.latestAttempt.status.toLowerCase()}` : j.dispatch === "NOT_DISPATCHED" ? "Not dispatched" : j.dispatch.toLowerCase()} note={j.dispatch === "NOT_DISPATCHED" && j.status === "FUNDING_PENDING" ? "Dispatch waits for confirmed funding" : undefined} />
        <Axis label="Delivery decision" value={r?.outcome.deliveryVerdict ? <StatusBadge status={r.outcome.deliveryVerdict} /> : "Not decided"} note={r?.outcome.reasonCode ?? undefined} />
        <Axis label="What the work found" value={r ? outcomeText(r.outcome.subjectOutcome) : "Not assessed yet"} note="Separate from whether delivery was accepted" />
      </div>
      <KV rows={[
        ["Delivery deadline", `${utc(j.deliveryDeadline)} (${relative(j.deliveryDeadline)})`],
        ["Review deadline", `${utc(j.reviewDeadline)} (${relative(j.reviewDeadline)})`],
        ["Funding", <TxLink key="f" hash={j.chain.fundedTx} />],
        ["Evidence committed", <TxLink key="e" hash={j.chain.evidenceTx} />],
        ["Settlement", <TxLink key="s" hash={j.chain.finalTx} />],
        ["Last update", utc(j.updatedAt)],
      ]} />
    </div>
  );
}

function Activity({ j, r }: { j: JobStatus; r: Receipt | null }) {
  // Built only from recorded facts: reported and confirmed transactions, the latest attempt, the verdict.
  const items: { title: string; body: React.ReactNode; state: "done" | "current" | "failed" | undefined }[] = [];
  for (const s of j.reportedFundingTxs) items.push({ title: "Funding transaction reported", body: <><TxLink hash={s.txHash} /> · observed: {s.observation.toLowerCase()}</>, state: "done" });
  items.push({ title: "Funding confirmed on chain", body: j.chain.fundedTx ? <><TxLink hash={j.chain.fundedTx} />{j.chain.fundedBlock ? ` · block ${j.chain.fundedBlock}` : ""}</> : "Not yet", state: j.chain.fundedTx ? "done" : "current" });
  items.push({ title: "Work dispatched to the provider", body: j.latestAttempt ? `Attempt ${j.latestAttempt.attemptNo}, ${j.latestAttempt.status.toLowerCase()}` : j.dispatch.replace(/_/g, " ").toLowerCase(), state: j.dispatch === "DISPATCHED" || j.latestAttempt ? "done" : undefined });
  items.push({ title: "Evidence committed on chain", body: j.chain.evidenceTx ? <><TxLink hash={j.chain.evidenceTx} /> · evidence hash <span className="mono-sm">{shortHash(j.evidenceHash)}</span></> : "Not yet", state: j.chain.evidenceTx ? "done" : undefined });
  items.push({
    title: "Verdict and settlement",
    body: r?.outcome.deliveryVerdict ? <>{r.outcome.deliveryVerdict === "ACCEPT" ? "Accepted" : "Rejected"}{r.outcome.reasonCode ? ` (${r.outcome.reasonCode})` : ""}{r.outcome.evaluatedAt ? ` · ${utc(r.outcome.evaluatedAt)}` : ""} · <TxLink hash={j.chain.finalTx} /></> : j.status === "EXPIRED" ? <>Expired · <TxLink hash={j.chain.finalTx} /></> : "Not yet",
    state: j.chain.finalTx ? (j.status === "COMPLETED" ? "done" : "failed") : undefined,
  });
  return (
    <ol className="steps">
      {items.map((it, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed order
        <li key={i} data-state={it.state}>
          <span className="dotn" aria-hidden="true">{i + 1}</span>
          <div className="st-title">{it.title}</div>
          <div className="st-body">{it.body}</div>
        </li>
      ))}
    </ol>
  );
}

function Deliverables({ jobId }: { jobId: string }) {
  const { org, base } = useWorkspace();
  const a = useApi<ArtifactList>(`/v2/jobs/${jobId}/artifacts`, org);
  return (
    <ApiView s={a} what="deliverables" isEmpty={(d) => d.files.length === 0} empty={<StateBlock title="No verified delivery yet">Files appear once the provider's evidence matches the hash committed on chain.</StateBlock>}>
      {(d) => (
        <div className="stack">
          <p className="muted small" style={{ margin: 0 }}>Evidence hash <span className="mono-sm">{d.evidenceHash}</span>. A file's hash proves it is the file that was committed; it says nothing about whether the content is right.</p>
          <div className="table-wrap">
            <table className="dtable">
              <thead><tr><th scope="col">File</th><th scope="col">Type</th><th scope="col" className="num">Size</th><th scope="col">sha256</th><th scope="col">Access</th></tr></thead>
              <tbody>
                {d.files.map((f) => (
                  <tr key={f.name}>
                    <td>{f.available ? <a href={`${base}/jobs/${jobId}/evidence/${encodeURIComponent(f.name)}`}>{f.name}</a> : f.name}</td>
                    <td className="muted">{f.mediaType}</td>
                    <td className="num">{f.bytes.toLocaleString()} B</td>
                    <td className="mono-sm">{shortHash(f.sha256, 10, 6)}</td>
                    <td>{f.available ? "Available" : <span className="muted">Deleted under retention</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </ApiView>
  );
}

function Evaluation({ r }: { r: Receipt | null }) {
  if (!r) return <StateBlock title="No evaluation yet">The verdict appears after the evaluator checks the committed evidence.</StateBlock>;
  const o = r.outcome;
  return (
    <div className="stack">
      <KV rows={[
        ["Delivery decision", o.deliveryVerdict ? <StatusBadge key="d" status={o.deliveryVerdict} /> : "Not decided"],
        ["Reason code", o.reasonCode ?? "—"],
        ["What it means", o.meaning],
        ["Evaluator", <AddressLink key="e" address={o.evaluator} />],
        ["Profile", typeof o.profile === "string" ? o.profile : `${o.profile.id}@${o.profile.version}`],
        ["Evaluated", utc(o.evaluatedAt)],
        ["Inconclusive runs", String(o.inconclusiveEvaluations)],
      ]} />
      <div className="card">
        <h3 className="h3">What the work found</h3>
        <p className="muted small">This is the subject outcome (for example, defects found in your API). It is separate from whether the provider's delivery was accepted.</p>
        {typeof o.subjectOutcome === "string" ? <p>{o.subjectOutcome}</p> : <pre className="codeblock">{JSON.stringify(o.subjectOutcome, null, 2)}</pre>}
      </div>
      {r.limitations.length > 0 && <ul className="muted small" style={{ margin: 0, paddingLeft: 18 }}>{r.limitations.map((l) => <li key={l}>{l}</li>)}</ul>}
    </div>
  );
}

function Payments({ r, jobId }: { r: Receipt | null; jobId: string }) {
  const { base } = useWorkspace();
  if (!r) return <StateBlock title="No receipt yet" />;
  return (
    <div className="stack">
      <TestnetNotice />
      <KV rows={[
        ["Reserved", <Amount key="t" baseUnits={r.fees.total.baseUnits} unit={r.chain.tokenSymbol} />],
        ["Worker", <Amount key="w" baseUnits={r.fees.worker.baseUnits} unit={r.chain.tokenSymbol} />],
        ["Evaluator", <Amount key="e" baseUnits={r.fees.evaluator.baseUnits} unit={r.chain.tokenSymbol} />],
        ["Platform", <Amount key="p" baseUnits={r.fees.platform.baseUnits} unit={r.chain.tokenSymbol} />],
        ["Final", r.final ? "Yes" : "Not final yet"],
      ]} />
      <p className="muted small" style={{ margin: 0 }}>{r.fees.disclosure}</p>
      {r.claims.length > 0 && (
        <div className="table-wrap">
          <table className="dtable">
            <thead><tr><th scope="col">To</th><th scope="col">Beneficiary</th><th scope="col" className="num">Allocated</th><th scope="col">State</th><th scope="col">Claim transaction</th></tr></thead>
            <tbody>
              {r.claims.map((c) => (
                <tr key={`${c.role}-${c.beneficiary}`}>
                  <td>{c.role}</td>
                  <td><AddressLink address={c.beneficiary} /></td>
                  <td className="num"><Amount baseUnits={c.allocated.baseUnits} unit={r.chain.tokenSymbol} /></td>
                  <td>{c.paid ? <StatusBadge status="PAID">Paid</StatusBadge> : <StatusBadge status="PENDING">Claimable, not yet transferred</StatusBadge>}</td>
                  <td><TxLink hash={c.claimTx} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <a className="btn" href={`${base}/jobs/${jobId}/receipt`}>Open the receipt</a>
    </div>
  );
}

function JobDetail({ jobId }: { jobId: string }) {
  const { org, base } = useWorkspace();
  const sp = useSearchParams();
  const router = useRouter();
  const tab = (TABS as readonly string[]).includes(sp.get("tab") ?? "") ? (sp.get("tab") as Tab) : "overview";
  const job = useApi<JobStatus>(`/v2/jobs/${jobId}`, org, 5000);
  const terminal = job.data && ["COMPLETED", "REJECTED", "EXPIRED"].includes(job.data.status);
  const receipt = useApi<Receipt>(job.data && job.data.status !== "FUNDING_PENDING" ? `/v2/jobs/${jobId}/receipt` : null, org, terminal ? undefined : 10000);
  const quote = useApi<QuoteLite>(job.data ? `/v2/quotes/${encodeURIComponent(job.data.quoteId)}` : null, org);

  return (
    <div>
      <Crumbs items={[{ href: `${base}/jobs`, label: "Jobs" }, { label: shortHash(jobId, 8, 6) }]} />
      <ApiView s={job} what="this job">
        {(j) => (
          <>
            <PageHeader
              eyebrow={<span className="mono-sm">{quote.data ? `${quote.data.categoryId} · ${quote.data.capability}` : "job"}</span>}
              title={<span className="mono-sm" style={{ fontSize: "0.6em", letterSpacing: 0 }}>{jobId}</span>}
              sub={nextStep(j)}
              actions={<StatusBadge status={j.status} />}
            />
            <div className="tabs" role="tablist" aria-label="Job sections">
              {TABS.map((t) => (
                <button key={t} type="button" role="tab" className="tab" aria-selected={tab === t} onClick={() => router.replace(`${base}/jobs/${jobId}${t === "overview" ? "" : `?tab=${t}`}`, { scroll: false })}>
                  {t[0]?.toUpperCase()}{t.slice(1)}
                </button>
              ))}
            </div>
            <div role="tabpanel" aria-label={tab}>
              {tab === "overview" && <Overview j={j} r={receipt.data} />}
              {tab === "activity" && <Activity j={j} r={receipt.data} />}
              {tab === "deliverables" && <Deliverables jobId={jobId} />}
              {tab === "evaluation" && <Evaluation r={receipt.data} />}
              {tab === "payments" && <Payments r={receipt.data} jobId={jobId} />}
              {tab === "agreement" && (quote.error && !quote.data ? <ErrorState error={quote.error} what="the agreement" /> : quote.data ? (
                <div className="stack">
                  <KV rows={[
                    ["Quote", <span key="q" className="mono-sm">{quote.data.quoteId}</span>],
                    ["Service version", <span key="s" className="mono-sm">{quote.data.serviceVersionId}</span>],
                    ["Profile", `${quote.data.profile.id}@${quote.data.profile.version}`],
                    ["Terms hash", <Hash key="t" value={j.termsHash} />],
                  ]} />
                  <p className="muted small">These terms are frozen. A later version of the service never changes this job.</p>
                  <a className="btn" href={`${base}/request/new?category=${quote.data.categoryId}`}>Repeat as a new request</a>
                  <RawRecord value={quote.data.agreement} label="Agreement document" />
                </div>
              ) : <div className="skeleton" style={{ height: 80 }} />)}
            </div>
            <RawRecord value={{ job: j, receipt: receipt.data }} />
          </>
        )}
      </ApiView>
    </div>
  );
}

/** B06: one job page for buyer, provider and evaluator; the API decides what each may see. */
export default function JobPage({ params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = use(params);
  if (!/^0x[0-9a-fA-F]{64}$/.test(jobId)) return <StateBlock title="That isn't a job ID">Job IDs are 0x followed by 64 hex characters.</StateBlock>;
  return (
    <Suspense fallback={<div className="skeleton" style={{ height: 40 }} />}>
      <JobDetail jobId={jobId.toLowerCase()} />
    </Suspense>
  );
}
