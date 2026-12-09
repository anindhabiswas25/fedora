"use client";

import { useState } from "react";
import { ActionResult, ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { PROFILES } from "@/lib/catalog";
import { connect, signMessage } from "@/lib/wallet";

interface Evaluator { evaluatorId: string; operatorOrgId: string; address: string; profiles: string[]; capacity: number; declaredConflicts: string[]; status: string }

/** E01 / E02: an independent evaluator registers keys and the profiles it evaluates; the platform activates them. */
export default function EvaluatePage() {
  const { org, ws } = useWorkspace();
  const ev = useApi<{ data: Evaluator[] }>("/v2/evaluators", org);
  const [profiles, setProfiles] = useState<string[]>([]);
  const [capacity, setCapacity] = useState("10");
  const [conflicts, setConflicts] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function register() {
    const cap = Number(capacity);
    if (!profiles.length) return setError(new Error("Choose at least one profile."));
    if (!Number.isInteger(cap) || cap < 1 || cap > 10000) return setError(new Error("Capacity is 1 to 10000 concurrent jobs."));
    const cs = conflicts.split(/[\s,]+/).filter(Boolean);
    setBusy(true);
    setError(null);
    try {
      const address = (await connect()).toLowerCase();
      const signature = await signMessage(address, `fedora:evaluator-registration:${org}:${address}`);
      const r = await api<Evaluator>("/v2/evaluators", { method: "POST", org, body: { address, signature, profiles, capacity: cap, ...(cs.length ? { conflicts: cs } : {}) }, idempotencyKey: newIdempotencyKey() });
      setOk(`Registered ${r.evaluatorId ?? ""}. It stays pending until the platform activates it.`);
      ev.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const mine = (ev.data?.data ?? []).filter((e) => e.operatorOrgId === org);
  return (
    <div className="stack">
      <PageHeader title="Evaluator" sub="Evaluators check deliveries against a profile and sign verdicts. They're paid for a verdict either way, so they have no stake in accepting." />
      {ws.kind !== "evaluator" ? (
        <StateBlock title="Evaluator registration needs an evaluator organization" action={<a className="btn" href="/onboarding">Create one</a>}>Human reviewers don't register here: buyers name your wallet on a request, and the review shows under Reviews.</StateBlock>
      ) : (
        <section className="card stack">
          <h2 className="h3">Register an evaluator key</h2>
          <fieldset className="fs-group">
            <legend>Profiles you evaluate</legend>
            <div className="grid-3">{PROFILES.map((p) => <label key={p.profileId} className="checkbox mono-sm"><input type="checkbox" checked={profiles.includes(p.profileId)} onChange={(e) => setProfiles(e.target.checked ? [...profiles, p.profileId] : profiles.filter((x) => x !== p.profileId))} /> {p.profileId}</label>)}</div>
          </fieldset>
          <div className="grid-2">
            <div className="field"><label htmlFor="cap">Concurrent jobs</label><input id="cap" className="input" inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value)} /></div>
            <div className="field"><label htmlFor="cf">Conflicts (organization IDs)</label><input id="cf" className="input mono-sm" value={conflicts} onChange={(e) => setConflicts(e.target.value)} placeholder="org_…, org_…" /><span className="help">Providers you must never evaluate.</span></div>
          </div>
          <ActionResult error={error} ok={ok} />
          <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void register()}>{busy ? "Waiting for wallet…" : "Sign and register the connected wallet"}</button></div>
          <p className="muted small" style={{ margin: 0 }}>Your wallet signs a plain message proving you control the key. It moves no funds.</p>
        </section>
      )}
      <section className="stack">
        <h2 className="h3">Active evaluators</h2>
        <ApiView s={ev} what="evaluators" isEmpty={(d) => d.data.length === 0} empty={<StateBlock title="No active external evaluators">The first-party automated evaluator handles deterministic profiles today.</StateBlock>}>
          {(d) => (
            <div className="table-wrap">
              <table className="dtable">
                <thead><tr><th scope="col">Evaluator</th><th scope="col">Operator</th><th scope="col">Profiles</th><th scope="col" className="num">Capacity</th><th scope="col">State</th></tr></thead>
                <tbody>{d.data.map((e) => <tr key={e.evaluatorId}><td className="mono-sm">{e.evaluatorId}</td><td className="mono-sm">{e.operatorOrgId}{e.operatorOrgId === org ? " (you)" : ""}</td><td className="mono-sm">{e.profiles.join(", ")}</td><td className="num">{e.capacity}</td><td><StatusBadge status={e.status} /></td></tr>)}</tbody>
              </table>
            </div>
          )}
        </ApiView>
        {ws.kind === "evaluator" && mine.length === 0 && <p className="muted small" style={{ margin: 0 }}>Only active evaluators are listed; a key you registered shows here once activated.</p>}
      </section>
    </div>
  );
}
