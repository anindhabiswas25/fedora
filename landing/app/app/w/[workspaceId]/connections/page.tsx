"use client";

import { useRef, useState } from "react";
import { ActionResult, CopyButton } from "@/components/app/kit";
import { PagedList } from "@/components/app/paged";
import { useWorkspace } from "@/components/app/shell";
import { Notice, PageHeader, StateBlock } from "@/components/ui";
import { relative } from "@/lib/format";
import { api, newIdempotencyKey } from "@/lib/api";

const SCOPES: Record<string, string[]> = {
  customer: ["quotes:create", "quotes:read", "jobs:prepare", "jobs:fund", "jobs:read", "mandates:write", "targets:write", "audit:read", "exports:create"],
  provider: ["registry:read", "registry:write", "provider:quotes:sign", "provider:jobs", "jobs:read", "audit:read"],
  evaluator: ["evaluators:write", "jobs:read", "audit:read"],
};

/** B16 / D12: service principals for agents, the provider SDK and CI. The secret is shown once, here only. */
export default function ConnectionsPage() {
  const { org, ws } = useWorkspace();
  const [tick, setTick] = useState(0);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [created, setCreated] = useState<{ principalId: string; clientSecret: string; scopes: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const key = useRef(newIdempotencyKey());
  const available = SCOPES[ws.kind] ?? [];

  async function create() {
    if (!name.trim() || scopes.length === 0) return setError(new Error("Name the connection and choose at least one scope."));
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ principalId: string; clientSecret: string; scopes: string[] }>("/v1/principals", { method: "POST", org, body: { name: name.trim(), scopes }, idempotencyKey: key.current });
      setTick((t) => t + 1);
      setCreated(r);
      setName("");
      setScopes([]);
      key.current = newIdempotencyKey();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function revoke(id: string) {
    if (!window.confirm(`Revoke ${id}? Anything using its secret stops working immediately.`)) return;
    try {
      await api(`/v1/principals/${id}/revoke`, { method: "POST", org, body: {}, idempotencyKey: newIdempotencyKey() });
      setTick((t) => t + 1);
    } catch (e) {
      setError(e);
    }
  }

  return (
    <div className="stack">
      <PageHeader title={ws.kind === "provider" ? "Credentials" : "Agent connections"} sub="A service principal lets software act for this organization with only the scopes you grant. Human and agent buyers go through the same policy checks; a principal never holds spending authority beyond your mandate." />
      {created && (
        <Notice tone="warn" title="Copy this secret now.">
          It is shown once and Fedora stores only its hash. Keep it in a secret manager, never in source code.
          <div className="row" style={{ marginTop: 8 }}>
            <code className="mono-sm" style={{ wordBreak: "break-all" }}>{created.clientSecret}</code>
            <CopyButton value={created.clientSecret} />
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCreated(null)}>I've stored it</button>
          </div>
          <div className="small" style={{ marginTop: 6 }}>Principal <span className="mono-sm">{created.principalId}</span> · {created.scopes.join(", ")}</div>
        </Notice>
      )}
      <section className="card stack">
        <h2 className="h3">New connection</h2>
        <div className="field">
          <label htmlFor="pn">Name</label>
          <input id="pn" className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. procurement-agent, ci" />
        </div>
        <fieldset className="fs-group">
          <legend>Scopes</legend>
          <div className="grid-3">
            {available.map((s) => (
              <label key={s} className="checkbox mono-sm"><input type="checkbox" checked={scopes.includes(s)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))} /> {s}</label>
            ))}
          </div>
          <span className="help">You can grant only scopes you hold yourself.</span>
        </fieldset>
        <ActionResult error={error} />
        <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void create()}>{busy ? "Creating…" : "Create and show the secret"}</button></div>
      </section>
      <section className="stack">
        <h2 className="h3">Active connections</h2>
        <PagedList<{ principalId: string; name: string; scopes: string[]; createdAt: string }>
          key={tick}
          path="/v1/principals?limit=25"
          org={org}
          what="connections"
          empty={<StateBlock title="No connections yet">Create one above for an agent, a worker or CI.</StateBlock>}
        >
          {(rows) => (
            <div className="table-wrap">
              <table className="dtable">
                <thead><tr><th scope="col">Name</th><th scope="col">Scopes</th><th scope="col">Created</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>{rows.map((p) => (
                  <tr key={p.principalId}>
                    <td>{p.name}<br /><span className="muted small mono-sm">{p.principalId}</span></td>
                    <td className="mono-sm small">{p.scopes.join(", ")}</td>
                    <td className="small muted">{relative(p.createdAt)}</td>
                    <td><button type="button" className="btn btn-sm btn-danger" onClick={() => void revoke(p.principalId)}>Revoke</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </PagedList>
        <p className="muted small" style={{ margin: 0 }}>Secrets are never shown again. Revocation is recorded in the audit log.</p>
      </section>
    </div>
  );
}
