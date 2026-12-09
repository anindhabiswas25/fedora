"use client";

import { useWorkspace } from "@/components/app/shell";
import { KV, PageHeader } from "@/components/ui";

/** G01: the organization, its kind and your role. */
export default function OrganizationPage() {
  const { ws, me, base } = useWorkspace();
  const links = [
    ["Members and roles", "organization/members", "Invite verified wallets, change roles, remove members. Separation of duties is enforced by the API."],
    ["Policy", "organization/policy", "Which categories, providers, profiles, runtimes and data classes are allowed, enforced on every quote and mandate."],
    ["Audit", "organization/audit", "Every allow and deny decision the API recorded for this organization."],
    ["Billing", "organization/billing", "How fees work on testnet today."],
  ];
  return (
    <div className="stack">
      <PageHeader title={ws.name} sub="Organization settings." />
      <KV rows={[
        ["Organization ID", <span key="o" className="mono-sm">{ws.orgId}</span>],
        ["Kind", ws.kind],
        ["Your role", ws.role],
        ["Your principal", <span key="p" className="mono-sm">{me.principalId}</span>],
      ]} />
      <div className="grid-2">
        {links.map(([t, h, d]) => (
          <a key={h} className="card card-link stack-sm" href={`${base}/${h}`}><span className="card-title">{t}</span><span className="muted small">{d}</span></a>
        ))}
      </div>
    </div>
  );
}
