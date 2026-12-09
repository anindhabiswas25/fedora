"use client";

import { use } from "react";
import { ActionButton } from "@/components/app/action";
import { ApiView, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Crumbs, KV, PageHeader, StatusBadge } from "@/components/ui";
import { useApi } from "@/lib/api";
import { utc } from "@/lib/format";

interface Lease {
  leaseId: string; status: string; providerOrgId: string; buyerOrgId: string; serviceVersionId: string; startAt: number; endAt: number;
  units: { total: number; used: number; reserved: number; released: number; remaining: number }; maxConcurrent: number; note: string;
}

export default function LeasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { org, base } = useWorkspace();
  const l = useApi<Lease>(`/v2/leases/${encodeURIComponent(id)}`, org);
  const p = `/v2/leases/${id}`;
  return (
    <div>
      <Crumbs items={[{ href: `${base}/entitlements`, label: "Leases" }, { label: id }]} />
      <ApiView s={l} what="this lease">
        {(d) => {
          const buyer = d.buyerOrgId === org;
          return (
            <div className="stack">
              <PageHeader title="Lease" sub={<span className="mono-sm">{d.leaseId}</span>} actions={<StatusBadge status={d.status} />} />
              <KV rows={[
                ["Service version", <span key="s" className="mono-sm">{d.serviceVersionId}</span>],
                ["Provider", <span key="p" className="mono-sm">{d.providerOrgId}</span>],
                ["Buyer", <span key="b" className="mono-sm">{d.buyerOrgId}</span>],
                ["Window", `${utc(d.startAt)} to ${utc(d.endAt)}`],
                ["Units", `${d.units.used} used · ${d.units.reserved} reserved · ${d.units.remaining} remaining of ${d.units.total}`],
                ["At once", String(d.maxConcurrent)],
              ]} />
              <p className="muted small" style={{ margin: 0 }}>{d.note}</p>
              <div className="row">
                {buyer && d.status === "OFFERED" && <ActionButton path={`${p}/accept`} org={org} label="Accept" tone="btn-primary" onDone={l.reload} />}
                {buyer && d.status === "OFFERED" && <ActionButton path={`${p}/decline`} org={org} label="Decline" onDone={l.reload} />}
                {(d.status === "OFFERED" || d.status === "ACTIVE") && <ActionButton path={`${p}/revoke`} org={org} label="Revoke" tone="btn-danger" confirm="Revoke this lease? Jobs already funded continue." onDone={l.reload} />}
              </div>
              <RawRecord value={d} />
            </div>
          );
        }}
      </ApiView>
    </div>
  );
}
