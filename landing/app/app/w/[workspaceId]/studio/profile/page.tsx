"use client";

import { useRef, useState } from "react";
import { ActionResult } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { PageHeader } from "@/components/ui";
import { api, newIdempotencyKey } from "@/lib/api";

/** D02: the provider profile buyers see on every service. */
export default function ProviderProfilePage() {
  const { org, ws } = useWorkspace();
  const [name, setName] = useState(ws.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<{ id: string } | null>(null);
  const key = useRef(newIdempotencyKey());
  async function register() {
    setBusy(true);
    setError(null);
    try {
      setDone(await api<{ id: string }>("/v1/providers", { method: "POST", org, body: { displayName: name.trim() }, idempotencyKey: key.current }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack">
      <PageHeader title="Provider profile" sub="Register the name buyers see. Fedora marks its own reference services as first-party; yours never are." />
      <section className="card stack">
        <div className="field">
          <label htmlFor="dn">Display name</label>
          <input id="dn" className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          <span className="help">Use your organization's real name. Impersonating another organization gets the profile removed.</span>
        </div>
        <ActionResult error={error} ok={done ? <>Registered as <span className="mono-sm">{done.id}</span>.</> : undefined} />
        <div><button type="button" className="btn btn-primary" disabled={busy || !name.trim() || !!done} onClick={() => void register()}>{busy ? "Registering…" : "Register profile"}</button></div>
        <p className="muted small" style={{ margin: 0 }}>A profile is registered once per organization; the API answers with a conflict if it already exists. Public reputation is limited to observed delivery history; there are no ratings.</p>
      </section>
    </div>
  );
}
