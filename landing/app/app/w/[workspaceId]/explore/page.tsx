"use client";

import { useState } from "react";
import { ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Amount, PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { useApi } from "@/lib/api";
import { shortHash } from "@/lib/format";

interface LiveCategory { categoryId: string; displayName: string; status: string; hireable: boolean; hireableServiceVersions: number }
interface Version {
  serviceVersionId: string; version: string; categoryId: string; capabilities: string[];
  profiles: { id: string; version: string }[]; provider: { name: string; firstParty: boolean };
  priceBaseUnits: string; runtimeTier: string | null; dataClassMax: string; riskTier: string;
  qualification: { id: string; expiresAt: string | null } | null; hireable: boolean;
}

/**
 * B01: the marketplace as this workspace sees it. Unlike the public catalog snapshot, these lists are live
 * and include private services this organization was granted access to.
 */
export default function ExplorePage() {
  const { org, base, ws } = useWorkspace();
  const [cat, setCat] = useState("");
  const [dataClass, setDataClass] = useState("");
  const cats = useApi<{ data: LiveCategory[] }>("/v2/categories", org);
  const qs = new URLSearchParams({ limit: "50", ...(cat ? { categoryId: cat } : {}), ...(dataClass ? { dataClass } : {}) });
  const svcs = useApi<{ data: Version[] }>(`/v2/services?${qs}`, org);
  return (
    <div className="stack">
      <PageHeader title="Explore" sub="Hireable service versions, live from the registry, cheapest first. Includes private services shared with this workspace." actions={<a className="btn btn-ghost" href="/marketplace">Public marketplace</a>} />
      <div className="row">
        <div className="field" style={{ minWidth: 260 }}>
          <label htmlFor="cat">Category</label>
          <select id="cat" className="select" value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">All categories</option>
            {(cats.data?.data ?? []).map((c) => <option key={c.categoryId} value={c.categoryId}>{c.displayName} · {c.hireable ? `${c.hireableServiceVersions} hireable` : c.status.toLowerCase()}</option>)}
          </select>
        </div>
        <div className="field" style={{ minWidth: 200 }}>
          <label htmlFor="dc">Accepts data class</label>
          <select id="dc" className="select" value={dataClass} onChange={(e) => setDataClass(e.target.value)}>
            <option value="">Any</option>
            <option value="public">Public</option>
            <option value="internal">Internal</option>
            <option value="confidential">Confidential</option>
            <option value="restricted">Restricted</option>
          </select>
        </div>
      </div>
      <ApiView s={svcs} what="services" isEmpty={(d) => d.data.length === 0} empty={<StateBlock title="No hireable service matches">Clear a filter. Categories without a hireable service are listed on the public marketplace with their status.</StateBlock>}>
        {(d) => (
          <div className="table-wrap">
            <table className="dtable">
              <caption className="sr-only">Hireable service versions</caption>
              <thead><tr><th scope="col">Category</th><th scope="col">Provider</th><th scope="col">Evaluation</th><th scope="col">Runtime</th><th scope="col">Max data</th><th scope="col" className="num">Provider price</th><th scope="col">Qualified until</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
              <tbody>
                {d.data.map((v) => (
                  <tr key={v.serviceVersionId}>
                    <td><span className="mono-sm">{v.categoryId}</span><br /><span className="muted small">v{v.version} · {shortHash(v.serviceVersionId, 8, 4)}</span></td>
                    <td>{v.provider.name}{v.provider.firstParty ? <span className="muted small"> (first-party)</span> : null}</td>
                    <td className="mono-sm">{v.profiles.map((p) => `${p.id}@${p.version}`).join(", ")}</td>
                    <td>{v.runtimeTier ?? "—"}</td>
                    <td>{v.dataClassMax}</td>
                    <td className="num"><Amount baseUnits={v.priceBaseUnits} /></td>
                    <td className="small">{v.qualification?.expiresAt ? v.qualification.expiresAt.slice(0, 10) : <StatusBadge status="PENDING">none</StatusBadge>}</td>
                    <td>{ws.kind === "customer" && <a className="btn btn-sm" href={`${base}/request/new?category=${encodeURIComponent(v.categoryId)}`}>Request</a>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ApiView>
      <p className="muted small" style={{ margin: 0 }}>The provider price excludes evaluator and platform fees; the signed quote shows the full total before anything is reserved.</p>
    </div>
  );
}
