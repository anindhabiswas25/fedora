"use client";

import { useRef, useState } from "react";
import { ActionResult, ApiView, TxRunner } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Crumbs, Notice, PageHeader, TestnetNotice } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { decimalToBaseUnits, shortHash } from "@/lib/format";
import type { TxRequest } from "@/lib/wallet";

interface Version { serviceVersionId: string; version: string; categoryId: string; provider: { name: string }; priceBaseUnits: string }
interface Prepared { id: string; mandateId: string; vault: string; status: string; signer: string; transactions: TxRequest[] }

const ADDR = /^0x[0-9a-fA-F]{40}$/;

/** B15: create a capped mandate. The backend prepares transactions; only the owner's wallet sends them. */
export default function NewMandatePage() {
  const { me, org, base, ws } = useWorkspace();
  const versions = useApi<{ data: Version[] }>("/v2/services?limit=100", org);
  const [owner, setOwner] = useState(me.wallets[0] ?? "");
  const [agent, setAgent] = useState(me.wallets[0] ?? "");
  const [days, setDays] = useState("7");
  const [maxJob, setMaxJob] = useState("3600");
  const [perJob, setPerJob] = useState("0.5");
  const [daily, setDaily] = useState("2");
  const [total, setTotal] = useState("5");
  const [deposit, setDeposit] = useState("");
  const [allowed, setAllowed] = useState<string[]>([]);
  const [reviewers, setReviewers] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [synced, setSynced] = useState(false);
  const key = useRef(newIdempotencyKey());

  if (ws.kind !== "customer") return <Notice tone="info">Mandates belong to customer workspaces. This is a {ws.kind} workspace.</Notice>;

  function money(v: string, k: string, errs: Record<string, string>, optional = false): string | undefined {
    if (optional && !v.trim()) return undefined;
    try {
      const b = decimalToBaseUnits(v);
      if (!optional && b === 0n) errs[k] = "More than 0";
      return b.toString();
    } catch (e) {
      errs[k] = (e as Error).message;
      return undefined;
    }
  }

  async function prepare() {
    const errs: Record<string, string> = {};
    if (!ADDR.test(owner)) errs.owner = "A 0x… address";
    if (!ADDR.test(agent)) errs.agent = "A 0x… address";
    const d = Number(days);
    if (!Number.isInteger(d) || d < 1 || d > 365) errs.days = "1 to 365 days";
    const mj = Number(maxJob);
    if (!Number.isInteger(mj) || mj < 1 || mj > 86400) errs.maxJob = "1 to 86400 seconds";
    const pj = money(perJob, "perJob", errs);
    const dc = money(daily, "daily", errs);
    const tc = money(total, "total", errs);
    const dep = money(deposit, "deposit", errs, true);
    if (pj && dc && BigInt(pj) > BigInt(dc)) errs.perJob = "Can't exceed the daily cap";
    if (dc && tc && BigInt(dc) > BigInt(tc)) errs.daily = "Can't exceed the total cap";
    if (allowed.length === 0) errs.allowed = "Approve at least one service version";
    const revs = reviewers.split(/[\s,]+/).filter(Boolean);
    if (revs.some((r) => !ADDR.test(r))) errs.reviewers = "Each reviewer is a 0x… address";
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    setError(null);
    try {
      const p = await api<Prepared>("/v1/mandates/prepare", {
        method: "POST",
        org,
        idempotencyKey: key.current,
        body: {
          ownerAddress: owner, agentAddress: agent,
          validUntil: Math.floor(Date.now() / 1000) + d * 86400, maxJobDuration: mj,
          totalCap: tc, dailyCap: dc, perJobCap: pj,
          ...(dep && dep !== "0" ? { depositBaseUnits: dep } : {}),
          allowedServiceVersionIds: allowed,
          ...(revs.length ? { reviewers: revs } : {}),
        },
      });
      setPrep(p);
    } catch (e) {
      setError(e);
      key.current = newIdempotencyKey();
    } finally {
      setBusy(false);
    }
  }

  async function sync(id: string) {
    const m = await api<{ status: string }>(`/v1/mandates/${id}/sync`, { method: "POST", org, body: {}, idempotencyKey: newIdempotencyKey() });
    setSynced(true);
    if (m.status === "ACTIVE") window.location.href = `${base}/mandates/${id}`;
  }

  const field = (id: string, label: string, v: string, set: (s: string) => void, help?: string, mono = false) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className={`input${mono ? " mono-sm" : ""}`} value={v} onChange={(e) => set(e.target.value.trim())} aria-invalid={!!errors[id]} disabled={!!prep} />
      {help && <span className="help">{help}</span>}
      {errors[id] && <span className="err">{errors[id]}</span>}
    </div>
  );

  return (
    <div>
      <Crumbs items={[{ href: `${base}/wallet`, label: "Wallet and mandates" }, { label: "New mandate" }]} />
      <PageHeader title="New mandate" sub="Caps are enforced by your vault contract on chain, not by Fedora. Caps count gross reservations, so a refunded job still uses its share until the period resets." />
      <div className="split">
        <div className="stack" style={{ minWidth: 0 }}>
          <section className="card stack">
            <h2 className="h3">Who</h2>
            <div className="grid-2">
              {field("owner", "Owner wallet (signs these transactions)", owner, setOwner, "Owns the vault and can revoke the mandate at any time.", true)}
              {field("agent", "Agent wallet (sends funding transactions)", agent, setAgent, "Can fund jobs within the caps; can't withdraw. Use your own wallet to fund from this site.", true)}
            </div>
          </section>
          <section className="card stack">
            <h2 className="h3">Limits (tUSD8)</h2>
            <div className="grid-3">
              {field("perJob", "Per job", perJob, setPerJob)}
              {field("daily", "Per day", daily, setDaily)}
              {field("total", "Total", total, setTotal)}
            </div>
            <div className="grid-3">
              {field("days", "Valid for (days)", days, setDays)}
              {field("maxJob", "Longest job (seconds)", maxJob, setMaxJob, "Up to 86400")}
              {field("deposit", "Deposit now (optional)", deposit, setDeposit, "Adds approve + deposit transactions")}
            </div>
          </section>
          <section className="card stack">
            <h2 className="h3">Approved service versions</h2>
            <p className="muted small" style={{ margin: 0 }}>The agent can fund only these exact versions. A new version needs a new approval.</p>
            <ApiView s={versions} what="services">
              {(d) => (
                <fieldset className="fs-group" disabled={!!prep}>
                  <legend className="sr-only">Service versions</legend>
                  {d.data.map((v) => (
                    <label key={v.serviceVersionId} className="checkbox">
                      <input type="checkbox" checked={allowed.includes(v.serviceVersionId)} onChange={(e) => setAllowed(e.target.checked ? [...allowed, v.serviceVersionId] : allowed.filter((x) => x !== v.serviceVersionId))} />
                      <span><span className="mono-sm">{v.categoryId}</span> · {v.provider.name} · v{v.version} · <Amount baseUnits={v.priceBaseUnits} /> <span className="muted mono-sm">{shortHash(v.serviceVersionId, 8, 4)}</span></span>
                    </label>
                  ))}
                  {errors.allowed && <span className="err">{errors.allowed}</span>}
                </fieldset>
              )}
            </ApiView>
            <div className="field">
              <label htmlFor="reviewers">Human reviewers (optional)</label>
              <input id="reviewers" className="input mono-sm" value={reviewers} onChange={(e) => setReviewers(e.target.value)} placeholder="0x…, 0x…" disabled={!!prep} />
              <span className="help">Needed for categories that settle on a human verdict. Each must have signed in and have no tie to the provider.</span>
              {errors.reviewers && <span className="err">{errors.reviewers}</span>}
            </div>
          </section>
        </div>
        <aside className="sticky-side stack">
          <div className="card stack">
            <h2 className="h3">Create on chain</h2>
            {!prep ? (
              <>
                <ActionResult error={error} />
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void prepare()}>{busy ? "Preparing…" : "Prepare transactions"}</button>
                <p className="muted small" style={{ margin: 0 }}>Preparing sends nothing. You'll review each transaction in your wallet.</p>
              </>
            ) : (
              <>
                <p className="small" style={{ margin: 0 }}>Mandate <span className="mono-sm">{prep.id}</span> on vault <span className="mono-sm">{shortHash(prep.vault)}</span>. Send {prep.transactions.length} transaction{prep.transactions.length === 1 ? "" : "s"} in order from {shortHash(prep.signer)}.</p>
                <TxRunner txs={prep.transactions} from={prep.signer} onDone={() => sync(prep.id)} doneLabel="All confirmed. Reading the mandate back from chain…" />
                {synced && <Notice tone="info">Synced. If the mandate isn't active yet, the chain may need more confirmations: <a href={`${base}/mandates/${prep.id}`} style={{ color: "var(--emerald-300)" }}>open it</a> and sync again.</Notice>}
              </>
            )}
          </div>
          <TestnetNotice />
        </aside>
      </div>
    </div>
  );
}
