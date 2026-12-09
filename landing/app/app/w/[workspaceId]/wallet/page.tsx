"use client";

import { useState } from "react";
import type { MandateView } from "@/components/app/hooks";
import { PagedList } from "@/components/app/paged";
import { useWorkspace } from "@/components/app/shell";
import { ArrowIcon, PageHeader, StateBlock, StatusBadge, TestnetNotice } from "@/components/ui";
import { displayAmount, relative, utc } from "@/lib/format";
import { FAUCET_URL } from "@/lib/wallet";

const FILTERS = ["", "ACTIVE", "PREPARED", "REVOKED"] as const;

/** B11: the signed-in wallets and the workspace's mandates (GET /v1/mandates). */
export default function WalletPage() {
  const { me, org, base } = useWorkspace();
  const [status, setStatus] = useState<(typeof FILTERS)[number]>("");
  return (
    <div className="stack">
      <PageHeader title="Wallet and mandates" sub="Your funds stay in your own vault. A mandate lets an agent wallet spend from it, within caps you sign on chain." actions={<a className="btn btn-primary" href={`${base}/mandates/new`}>New mandate <ArrowIcon /></a>} />
      <TestnetNotice />
      <section className="card stack">
        <h2 className="h3">Signed-in wallets</h2>
        <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{me.wallets.map((w) => <li key={w} className="mono-sm">{w}</li>)}</ul>
        <p className="muted small" style={{ margin: 0 }}>Gas is paid in tQDAY and the escrow token is tUSD8. Get both from the <a href={FAUCET_URL} target="_blank" rel="noreferrer" style={{ color: "var(--emerald-300)" }}>QDay faucet</a>. Your wallet shows your balances; this page never asks for a private key.</p>
      </section>
      <section className="stack">
        <div className="row-between">
          <h2 className="h3">Mandates</h2>
          <nav className="filter-chips" aria-label="Mandate state">
            {FILTERS.map((f) => <button key={f || "all"} type="button" className="filter-chip" aria-pressed={status === f} onClick={() => setStatus(f)}>{f ? f.toLowerCase() : "all"}</button>)}
          </nav>
        </div>
        <PagedList<MandateView>
          path={`/v1/mandates?limit=25${status ? `&status=${status}` : ""}`}
          org={org}
          what="mandates"
          empty={<StateBlock title={status ? `No ${status.toLowerCase()} mandates` : "No mandates yet"} action={<a className="btn" href={`${base}/mandates/new`}>Create a mandate</a>} />}
        >
          {(rows) => (
            <div className="table-wrap">
              <table className="dtable">
                <thead><tr><th scope="col">Mandate</th><th scope="col">State</th><th scope="col" className="num">Per job</th><th scope="col" className="num">Daily</th><th scope="col" className="num">Total</th><th scope="col">Valid until</th><th scope="col">Synced</th></tr></thead>
                <tbody>
                  {rows.map((m) => (
                    <tr key={m.id}>
                      <td><a className="mono-sm" href={`${base}/mandates/${m.id}`}>{m.id}</a></td>
                      <td><StatusBadge status={m.status} /></td>
                      <td className="num">{displayAmount(m.perJobCap)}</td>
                      <td className="num">{displayAmount(m.dailyCap)}</td>
                      <td className="num">{displayAmount(m.totalCap)}</td>
                      <td className="small">{utc(m.validUntil)}</td>
                      <td className="small muted">{m.syncedAt ? relative(m.syncedAt) : "never"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PagedList>
        <p className="muted small" style={{ margin: 0 }}>States are the API's record as of the last sync with the chain. Open a mandate and sync it before relying on it.</p>
      </section>
    </div>
  );
}
