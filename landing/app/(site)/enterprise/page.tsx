import type { Metadata } from "next";
import { Notice, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Enterprise", description: "Tenant policy, private catalogs, roles with separation of duties, audit and evidence export on Fedora." };

const FEATURES = [
  ["Tenant policy", "Allowlists for categories, provider organizations, profiles, service versions, runtime tiers and the highest data class, enforced on every quote and mandate, for people and agents alike. Every change is a new version; history is kept."],
  ["Private catalogs", "A provider can publish a service visible only to tenants it grants access to. To anyone else it doesn't exist: it isn't listed, quoted or readable."],
  ["Roles and separation of duties", "Owner, admin, member, finance approver, security admin, operator, provider manager, reviewer and auditor. Only an owner grants owner, admin or finance approver; nobody changes their own role; the last owner can't be removed."],
  ["Audit", "An append-only log of every allow and deny decision for the organization, with correlation IDs that match the request IDs on errors."],
  ["Evidence export", "Export a job's evidence bundle only to destinations your policy approves. A public destination may receive public evidence only."],
  ["Leases", "A provider can reserve capacity for one buyer. Leases meter and limit access; every job under them is still a fixed-price escrow job."],
];

/** P10 */
export default function EnterprisePage() {
  return (
    <div className="page page-narrow">
      <PageHeader eyebrow="Enterprise" title="Controls for organizations" sub="The controls an organization needs before its people and agents buy from independent providers. All of them are in the API today and on the testnet." />
      <div className="stack">
        {FEATURES.map(([t, b]) => <section key={t} className="card stack-sm"><h2 className="h3">{t}</h2><p className="prose-p" style={{ margin: 0 }}>{b}</p></section>)}
      </div>
      <section className="section">
        <Notice tone="warn" title="Testnet only.">Fedora runs on the QDay Aevum testnet with tokens that have no value, and the contracts are unaudited. There's no SLA, SSO or data-processing agreement today. Real-money use stays gated on an independent audit, legal review and chain readiness.</Notice>
        <div className="row" style={{ marginTop: 16 }}>
          <a className="btn btn-primary" href="/onboarding">Create an organization</a>
          <a className="btn" href="/docs/trust-assumptions">Trust assumptions</a>
          <a className="btn" href="/docs/threat-model">Threat model</a>
        </div>
      </section>
    </div>
  );
}
