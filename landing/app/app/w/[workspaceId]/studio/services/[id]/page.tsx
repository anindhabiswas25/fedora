"use client";

import { use, useState } from "react";
import { ActionButton } from "@/components/app/action";
import { ActionResult, ApiView, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Crumbs, KV, Notice, PageHeader, StatusBadge } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { utc } from "@/lib/format";

interface Version {
  serviceVersionId: string; serviceId: string; version: string; status: string; categoryId: string; categoryStatus: string;
  capabilities: string[]; profiles: { id: string; version: string; hash: string }[]; serviceVersionHash: string;
  provider: { name: string }; priceBaseUnits: string; payoutAddress: string; riskTier: string; runtimeTier: string | null; dataClassMax: string;
  qualification: { id: string; expiresAt: string | null } | null; hireable: boolean; notHireableReason?: string; manifest?: unknown;
}

/** D06 / D08: one version: qualification, publication and why it is or isn't hireable. */
export default function VersionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { org, base } = useWorkspace();
  const v = useApi<Version>(`/v2/service-versions/${encodeURIComponent(id)}`, org);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [qual, setQual] = useState<unknown>(null);

  async function qualify(profileId: string) {
    setBusy(true);
    setError(null);
    try {
      setQual(await api(`/v2/service-versions/${id}/qualifications?profileId=${encodeURIComponent(profileId)}`, { method: "POST", org, body: {}, idempotencyKey: newIdempotencyKey() }));
      v.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Crumbs items={[{ href: `${base}/studio/services`, label: "Services" }, { label: id }]} />
      <ApiView s={v} what="this service version">
        {(d) => (
          <div className="stack">
            <PageHeader eyebrow={<span className="mono-sm">{d.categoryId}</span>} title={`Version ${d.version}`} sub={<span className="mono-sm">{d.serviceVersionId}</span>} actions={<StatusBadge status={d.status} />} />
            {d.hireable ? <Notice tone="ok" title="Hireable.">Buyers can request quotes for this version.</Notice> : <Notice tone="warn" title="Not hireable.">{d.notHireableReason ?? "See qualification and publication below."}</Notice>}
            <KV rows={[
              ["Category status", <StatusBadge key="c" status={d.categoryStatus} />],
              ["Capabilities", d.capabilities.join(", ")],
              ["Profiles", d.profiles.map((p) => `${p.id}@${p.version}`).join(", ")],
              ["Price", <Amount key="p" baseUnits={d.priceBaseUnits} />],
              ["Payout", <span key="po" className="mono-sm">{d.payoutAddress}</span>],
              ["Runtime / risk / max data", `${d.runtimeTier ?? "—"} / ${d.riskTier} / ${d.dataClassMax}`],
              ["Qualification", d.qualification ? `${d.qualification.id} · valid until ${utc(d.qualification.expiresAt)}` : "None"],
              ["Version hash", <span key="h" className="mono-sm">{d.serviceVersionHash}</span>],
            ]} />
            <section className="card stack">
              <h2 className="h3">Qualify</h2>
              <p className="muted small" style={{ margin: 0 }}>Runs this version against the profile's public gold cases. Your worker must lease and deliver the trials. A pass is valid for a limited time and must be renewed.</p>
              <div className="row">{d.profiles.map((p) => <button key={p.id} type="button" className="btn btn-sm" disabled={busy} onClick={() => void qualify(p.id)}>Qualify against {p.id}@{p.version}</button>)}</div>
              <ActionResult error={error} ok={qual ? "Qualification requested. Your worker can lease the trials now." : undefined} />
              {qual ? <RawRecord value={qual} label="Qualification" /> : null}
            </section>
            <section className="card stack">
              <h2 className="h3">Publish</h2>
              <p className="muted small" style={{ margin: 0 }}>Needs an unexpired qualification. Published versions can't be edited; publish a new version instead.</p>
              <div><ActionButton path={`/v2/service-versions/${id}/publish`} org={org} label="Publish this version" tone="btn-primary" confirm="Publish? Buyers will be able to request quotes for it." onDone={v.reload} /></div>
            </section>
            <RawRecord value={d.manifest ?? d} label="Manifest" />
          </div>
        )}
      </ApiView>
    </div>
  );
}
