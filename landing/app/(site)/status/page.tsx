import type { Metadata } from "next";
import { KV, Notice, PageHeader, StatusBadge } from "@/components/ui";
import { CATEGORIES, SNAPSHOT } from "@/lib/catalog";
import { CHAIN_ID, CHAIN_NAME, EXPLORER, utc } from "@/lib/format";
import { callApi } from "@/lib/server-api";

export const metadata: Metadata = { title: "Status", description: "Whether the Fedora API answers right now, and the status of each category." };
export const dynamic = "force-dynamic";

/** P12: one real probe, timed, plus the evidence-based category labels. No invented uptime numbers. */
export default async function StatusPage() {
  const started = Date.now();
  const res = await callApi("/healthz");
  const ms = Date.now() - started;
  const ok = !!res && res.ok && ((await res.json().catch(() => null)) as { ok?: boolean } | null)?.ok === true;
  const checkedAt = new Date().toISOString();
  return (
    <div className="page page-narrow">
      <PageHeader eyebrow="Status" title="Platform status" sub="Checked when this page loaded. Fedora doesn't publish uptime history yet." />
      <section className="card stack">
        <div className="row-between">
          <h2 className="h3" style={{ margin: 0 }}>Fedora API</h2>
          {ok ? <StatusBadge status="ACTIVE">Answering</StatusBadge> : <StatusBadge status="REJECTED">Unavailable</StatusBadge>}
        </div>
        <KV rows={[
          ["Checked", utc(checkedAt)],
          ["Response time", ok ? `${ms} ms` : "—"],
          ["Network", `${CHAIN_NAME} (${CHAIN_ID})`],
          ["Explorer", <a key="e" href={EXPLORER} target="_blank" rel="noreferrer">{EXPLORER}</a>],
        ]} />
        {!ok && <Notice tone="warn">The API didn't answer this check. Funded jobs are not affected on chain: deadlines and permissionless expiry still apply.</Notice>}
      </section>
      <section className="section">
        <h2 className="section-title">Categories</h2>
        <p className="section-sub">From the registry snapshot taken {utc(SNAPSHOT.takenAt)}. A label reflects evidence, not intent.</p>
        <div className="table-wrap">
          <table className="dtable">
            <thead><tr><th scope="col">Category</th><th scope="col">Status</th><th scope="col" className="num">Live services</th></tr></thead>
            <tbody>{CATEGORIES.map((c) => <tr key={c.categoryId}><td><a href={`/marketplace/categories/${c.categoryId}`}>{c.displayName}</a> <span className="mono-sm muted">{c.categoryId}</span></td><td><StatusBadge status={c.label} /></td><td className="num">{c.liveServices}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
