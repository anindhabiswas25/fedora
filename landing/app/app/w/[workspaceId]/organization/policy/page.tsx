"use client";

import { useEffect, useState } from "react";
import { ActionResult, ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Notice, PageHeader } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";

interface Policy {
  type: "fedora.tenant-policy"; schemaVersion: "1.0";
  allowedCategories?: string[]; allowedProviderOrgIds?: string[]; allowedProfiles?: string[]; allowedServiceVersionIds?: string[];
  allowedRuntimeTiers?: ("external" | "managed" | "private")[]; maxDataClass?: string;
  exportDestinations: { origin: string; classification: "tenant-private" | "public"; maxDataClass: string }[];
}
const LISTS = [
  ["allowedCategories", "Categories", "e.g. data.transform"],
  ["allowedProviderOrgIds", "Provider organizations", "org_…"],
  ["allowedProfiles", "Evaluation profiles", "e.g. api-replay-v1"],
  ["allowedServiceVersionIds", "Service versions", "sv_…"],
] as const;

/** G03: the tenant policy. Empty list = no restriction; a new save is a new version and history is kept. */
export default function PolicyPage() {
  const { org, ws } = useWorkspace();
  const p = useApi<{ policy: Policy; version: number }>(ws.kind === "customer" ? "/v2/policy" : null, org);
  const [draft, setDraft] = useState<Policy | null>(null);
  const [text, setText] = useState<Record<string, string>>({});
  const [json, setJson] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);

  useEffect(() => {
    if (!p.data) return;
    setDraft(p.data.policy);
    setText(Object.fromEntries(LISTS.map(([k]) => [k, (p.data?.policy[k] ?? []).join("\n")])));
    setJson(JSON.stringify(p.data.policy.exportDestinations, null, 2));
  }, [p.data]);

  if (ws.kind !== "customer") return <Notice tone="info">Tenant policy applies to customer workspaces.</Notice>;

  async function save() {
    if (!draft) return;
    let dest: Policy["exportDestinations"];
    try {
      dest = JSON.parse(json);
    } catch {
      return setError(new Error("Export destinations must be valid JSON."));
    }
    const next: Policy = { type: "fedora.tenant-policy", schemaVersion: "1.0", exportDestinations: dest };
    for (const [k] of LISTS) {
      const items = (text[k] ?? "").split(/[\s,]+/).filter(Boolean);
      if (items.length) next[k] = items;
    }
    if (draft.allowedRuntimeTiers?.length) next.allowedRuntimeTiers = draft.allowedRuntimeTiers;
    if (draft.maxDataClass) next.maxDataClass = draft.maxDataClass;
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const r = await api<{ version: number }>("/v2/policy", { method: "PUT", org, body: next, idempotencyKey: newIdempotencyKey() });
      setOk(`Saved as version ${r.version}. It applies to new quotes and mandates from now on.`);
      p.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageHeader title="Policy" sub="Rules every quote and mandate in this workspace must pass, for people and agents alike. Leave a list empty to allow everything of that kind." />
      <ApiView s={p} what="the policy">
        {(d) => draft && (
          <div className="stack">
            <p className="muted small" style={{ margin: 0 }}>Version {d.version}{d.version === 0 ? " (the default: no restrictions, no export destinations)" : ""}.</p>
            <section className="card stack">
              <h2 className="h3">Allowlists</h2>
              <div className="grid-2">
                {LISTS.map(([k, label, ph]) => (
                  <div key={k} className="field">
                    <label htmlFor={k}>{label}</label>
                    <textarea id={k} className="textarea mono-sm" style={{ minHeight: 90 }} placeholder={ph} value={text[k] ?? ""} onChange={(e) => setText({ ...text, [k]: e.target.value })} />
                    <span className="help">One per line. Empty allows all.</span>
                  </div>
                ))}
              </div>
              <fieldset className="fs-group">
                <legend>Runtime tiers (none checked allows all)</legend>
                <div className="row">
                  {(["external", "managed", "private"] as const).map((t) => (
                    <label key={t} className="checkbox"><input type="checkbox" checked={draft.allowedRuntimeTiers?.includes(t) ?? false} onChange={(e) => { const cur = draft.allowedRuntimeTiers ?? []; setDraft({ ...draft, allowedRuntimeTiers: e.target.checked ? [...cur, t] : cur.filter((x) => x !== t) }); }} /> {t}</label>
                  ))}
                </div>
              </fieldset>
              <div className="field" style={{ maxWidth: 320 }}>
                <label htmlFor="mdc">Highest data class allowed</label>
                <select id="mdc" className="select" value={draft.maxDataClass ?? ""} onChange={(e) => setDraft({ ...draft, maxDataClass: e.target.value || undefined })}>
                  <option value="">No limit</option>
                  <option value="public">Public</option><option value="internal">Internal</option><option value="confidential">Confidential</option><option value="restricted">Restricted</option>
                </select>
              </div>
            </section>
            <section className="card stack">
              <h2 className="h3">Evidence export destinations</h2>
              <div className="field">
                <label htmlFor="dest">Destinations (JSON)</label>
                <textarea id="dest" className="textarea code" style={{ minHeight: 140 }} value={json} onChange={(e) => setJson(e.target.value)} />
                <span className="help">Each: {`{ "origin": "https://…", "classification": "tenant-private" | "public", "maxDataClass": "…" }`}. A public destination may receive public evidence only.</span>
              </div>
            </section>
            <ActionResult error={error} ok={ok} />
            <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save as a new version"}</button></div>
          </div>
        )}
      </ApiView>
    </div>
  );
}
