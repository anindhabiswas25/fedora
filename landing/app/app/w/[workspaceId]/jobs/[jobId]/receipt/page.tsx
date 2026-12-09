"use client";

import { use } from "react";
import type { Receipt } from "@/components/app/jobs";
import { ApiView, CopyButton, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { AddressLink, Amount, Crumbs, Hash, KV, Notice, PageHeader, StatusBadge, TestnetNotice, TxLink } from "@/components/ui";
import { useApi } from "@/lib/api";
import { shortHash, utc } from "@/lib/format";

/** B08: a receipt a finance or audit reader can check on their own, without trusting this page. */
export default function ReceiptPage({ params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = use(params);
  const { org, base } = useWorkspace();
  const r = useApi<Receipt>(`/v2/jobs/${encodeURIComponent(jobId)}/receipt`, org);
  return (
    <div>
      <Crumbs items={[{ href: `${base}/jobs`, label: "Jobs" }, { href: `${base}/jobs/${jobId}`, label: shortHash(jobId, 8, 6) }, { label: "Receipt" }]} />
      <ApiView s={r} what="the receipt">
        {(d) => (
          <div className="stack">
            <PageHeader
              eyebrow="fedora.receipt"
              title="Receipt"
              sub={d.final ? "Final: settlement is recorded on chain." : "Not final yet: this receipt will change as the job progresses."}
              actions={
                <div className="row">
                  <StatusBadge status={d.status} />
                  <CopyButton value={JSON.stringify(d, null, 2)} label="Copy JSON" />
                  <button type="button" className="btn btn-sm" onClick={() => window.print()}>Print</button>
                </div>
              }
            />
            <TestnetNotice />
            <section className="card stack">
              <h2 className="h3">Parties and chain</h2>
              <KV rows={[
                ["Job", <span key="j" className="mono-sm">{d.jobId}</span>],
                ["Quote", <span key="q" className="mono-sm">{d.quoteId}</span>],
                ["Chain", String(d.chain.chainId)],
                ["Token", <>{d.chain.tokenSymbol} ({d.chain.decimals} decimals) <AddressLink address={d.chain.token} /></>],
                ["Escrow", <AddressLink key="e" address={d.chain.escrow} />],
                ["Vault", <AddressLink key="v" address={d.chain.vault} />],
                ["Mandate", <Hash key="m" value={d.chain.mandateId} />],
              ]} />
            </section>
            <section className="card stack">
              <h2 className="h3">Fees</h2>
              <KV rows={[
                ["Worker", <Amount key="w" baseUnits={d.fees.worker.baseUnits} unit={d.chain.tokenSymbol} />],
                ["Evaluator", <Amount key="e" baseUnits={d.fees.evaluator.baseUnits} unit={d.chain.tokenSymbol} />],
                ["Platform", <Amount key="p" baseUnits={d.fees.platform.baseUnits} unit={d.chain.tokenSymbol} />],
                ["Total reserved", <strong key="t"><Amount baseUnits={d.fees.total.baseUnits} unit={d.chain.tokenSymbol} /></strong>],
              ]} />
              <p className="muted small" style={{ margin: 0 }}>{d.fees.disclosure}</p>
            </section>
            <section className="card stack">
              <h2 className="h3">Outcome</h2>
              <KV rows={[
                ["Settlement path", d.outcome.settlementPath ?? "Not settled"],
                ["Delivery verdict", d.outcome.deliveryVerdict ?? "Not decided"],
                ["Reason code", d.outcome.reasonCode ?? "—"],
                ["Meaning", d.outcome.meaning],
                ["Evaluated", utc(d.outcome.evaluatedAt)],
                ["Evaluator", <AddressLink key="ev" address={d.outcome.evaluator} />],
                ["Delivery deadline", utc(d.deadlines.deliveryDeadline)],
                ["Review deadline", utc(d.deadlines.reviewDeadline)],
              ]} />
            </section>
            <section className="card stack">
              <h2 className="h3">Transactions</h2>
              <KV rows={[
                ["Funding", <TxLink key="f" hash={d.transactions.funding?.txHash} />],
                ["Evidence", <TxLink key="e" hash={d.transactions.evidence?.txHash} />],
                ["Settlement", <TxLink key="s" hash={d.transactions.settlement?.txHash} />],
              ]} />
              {d.claims.length > 0 && (
                <div className="table-wrap">
                  <table className="dtable">
                    <thead><tr><th scope="col">Role</th><th scope="col">Beneficiary</th><th scope="col" className="num">Allocated</th><th scope="col" className="num">Transferred</th><th scope="col">Credit</th><th scope="col">Claim</th></tr></thead>
                    <tbody>
                      {d.claims.map((c) => (
                        <tr key={`${c.role}-${c.beneficiary}`}>
                          <td>{c.role}</td>
                          <td><AddressLink address={c.beneficiary} /></td>
                          <td className="num"><Amount baseUnits={c.allocated.baseUnits} unit={d.chain.tokenSymbol} /></td>
                          <td className="num"><Amount baseUnits={c.transferred.baseUnits} unit={d.chain.tokenSymbol} /></td>
                          <td><TxLink hash={c.creditTx} /></td>
                          <td><TxLink hash={c.claimTx} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <section className="card stack">
              <h2 className="h3">Commitments</h2>
              <KV rows={Object.entries(d.commitments).map(([k, v]) => [
                k,
                v !== null && typeof v === "object" ? (
                  <span key={k}><span className="mono-sm">{v.id}@{v.version}</span> <Hash value={v.hash} /></span>
                ) : typeof v === "string" && !v.startsWith("0x") ? (
                  <span key={k} className="mono-sm">{v}</span>
                ) : (
                  <Hash key={k} value={v} />
                ),
              ])} />
              <Notice tone="info">Each hash is RFC 8785 canonical JSON hashed with keccak256 or sha256 as named. Anyone can recompute it from the documents and compare with the chain.</Notice>
            </section>
            <section className="card stack">
              <h2 className="h3">Evidence</h2>
              <p className="small" style={{ margin: 0 }}>Availability: {d.evidence.availability.replace(/_/g, " ").toLowerCase()}. {d.evidence.access}</p>
              {d.evidence.files.length > 0 && <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{d.evidence.files.map((f) => <li key={f.name}><span className="mono-sm">{f.name}</span> · {f.bytes.toLocaleString()} B · {shortHash(f.sha256, 10, 6)}{f.available ? "" : " · deleted under retention"}</li>)}</ul>}
              {d.evidence.providerClaimedTiming && <p className="muted small" style={{ margin: 0 }}>Provider-claimed timing (not verified): {utc(d.evidence.providerClaimedTiming.startedAt)} to {utc(d.evidence.providerClaimedTiming.endedAt)}</p>}
            </section>
            {d.limitations.length > 0 && (
              <section className="card stack">
                <h2 className="h3">Limitations</h2>
                <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>{d.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
              </section>
            )}
            <RawRecord value={d} label="Receipt JSON" />
          </div>
        )}
      </ApiView>
    </div>
  );
}
