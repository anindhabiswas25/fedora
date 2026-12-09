"use client";

import { useRef, useState } from "react";
import { ActionResult, ApiView } from "@/components/app/kit";
import { PagedList } from "@/components/app/paged";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Notice, PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { shortHash } from "@/lib/format";
import { api, newIdempotencyKey, useApi } from "@/lib/api";

interface LiveCategory { categoryId: string; displayName: string; status: string }
interface ProviderService {
  serviceId: string; slug: string; categoryId: string | null; visibility: string;
  versions: { serviceVersionId: string; version: string; status: string; hireable: boolean; notHireableReason?: string; priceBaseUnits: string; qualification: { expiresAt: string | null } | null }[];
}

/** D04 / D05: create a service, then publish signed versions of it and get them qualified. */
export default function ServicesPage() {
  const { org, base } = useWorkspace();
  const cats = useApi<{ data: LiveCategory[] }>("/v2/categories", org);
  const [tick, setTick] = useState(0);
  const [slug, setSlug] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [created, setCreated] = useState<{ id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const key = useRef(newIdempotencyKey());

  async function create() {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) return setError(new Error("Slug: lowercase letters, digits, - and _, up to 64."));
    if (!categoryId) return setError(new Error("Choose a category."));
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>("/v2/services", { method: "POST", org, body: { slug, categoryId, visibility }, idempotencyKey: key.current });
      setTick((t) => t + 1);
      setCreated(r);
      key.current = newIdempotencyKey();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <PageHeader title="Services" sub="A service lives in one category. Each version is an immutable, signed manifest; it becomes hireable only after it passes qualification against its profile's gold cases and you publish it." />
      <section className="card stack">
        <h2 className="h3">New service</h2>
        <div className="grid-3">
          <div className="field">
            <label htmlFor="slug">Slug</label>
            <input id="slug" className="input mono-sm" value={slug} onChange={(e) => setSlug(e.target.value.trim())} placeholder="invoice-extractor" />
          </div>
          <ApiView s={cats} what="categories">
            {(d) => (
              <div className="field">
                <label htmlFor="cat">Category</label>
                <select id="cat" className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">Choose…</option>
                  {d.data.map((c) => <option key={c.categoryId} value={c.categoryId}>{c.displayName} ({c.status.toLowerCase()})</option>)}
                </select>
                <span className="help">You can create a service in a category that isn't hireable yet; nobody can buy it until the category is tested.</span>
              </div>
            )}
          </ApiView>
          <div className="field">
            <label htmlFor="vis">Visibility</label>
            <select id="vis" className="select" value={visibility} onChange={(e) => setVisibility(e.target.value as "public" | "private")}>
              <option value="public">Public</option>
              <option value="private">Private (only tenants you grant)</option>
            </select>
          </div>
        </div>
        <ActionResult error={error} ok={created ? <>Created <span className="mono-sm">{created.id}</span>.</> : undefined} />
        <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void create()}>{busy ? "Creating…" : "Create service"}</button></div>
      </section>
      <Notice tone="info" title="Versions are published from the plugin SDK.">
        A version's manifest must be signed by your payout key, so it's built and signed with <span className="mono-sm">@fedora/plugin-sdk</span> or the CLI (<span className="mono-sm">POST /v2/services/&#123;id&#125;/versions</span>), never pasted into a browser. Open the version here to qualify and publish it.
      </Notice>
      <section className="stack">
        <h2 className="h3">Your services</h2>
        <PagedList<ProviderService> key={tick} path="/v2/provider/services?limit=25" org={org} what="services" empty={<StateBlock title="No services yet">Create one above, then publish a signed version with the plugin SDK.</StateBlock>}>
          {(rows) => (
            <div className="stack">
              {rows.map((sv) => (
                <div key={sv.serviceId} className="card stack-sm">
                  <div className="row-between">
                    <span><strong className="mono-sm">{sv.slug}</strong> · <span className="mono-sm">{sv.categoryId ?? "v1"}</span> · {sv.visibility}</span>
                    <span className="mono-sm muted">{sv.serviceId}</span>
                  </div>
                  {sv.versions.length === 0 ? (
                    <span className="muted small">No versions yet.</span>
                  ) : (
                    <div className="table-wrap">
                      <table className="dtable">
                        <thead><tr><th scope="col">Version</th><th scope="col">State</th><th scope="col">Hireable</th><th scope="col" className="num">Price</th><th scope="col">Qualified until</th></tr></thead>
                        <tbody>{sv.versions.map((v) => (
                          <tr key={v.serviceVersionId}>
                            <td><a href={`${base}/studio/services/${v.serviceVersionId}`}>v{v.version}</a> <span className="muted mono-sm">{shortHash(v.serviceVersionId, 8, 4)}</span></td>
                            <td><StatusBadge status={v.status} /></td>
                            <td>{v.hireable ? "Yes" : <span className="muted small">No: {v.notHireableReason ?? "not published"}</span>}</td>
                            <td className="num"><Amount baseUnits={v.priceBaseUnits} /></td>
                            <td className="small">{v.qualification?.expiresAt?.slice(0, 10) ?? "—"}</td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </PagedList>
      </section>
    </div>
  );
}
