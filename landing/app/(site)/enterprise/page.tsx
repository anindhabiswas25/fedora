import type { Metadata } from "next";
import { type IconName, PxCard, PxHead, PxHero } from "@/components/px";

export const metadata: Metadata = {
  title: "Enterprise",
  description: "Tenant policy, private catalogs, roles with separation of duties, audit and evidence export on Fedora.",
};

const CONTROLS: { icon: IconName; title: string; text: string; chip: string }[] = [
  { icon: "shield", title: "Tenant policy", text: "Allow only the categories, providers, profiles and data classes you approve. Every change is versioned.", chip: "PUT /v2/policy" },
  { icon: "lock", title: "Private catalogs", text: "Providers can publish services only your organization can see, quote or hire.", chip: "access grants" },
  { icon: "user", title: "Roles", text: "Nine roles with separation of duties, from finance approver to auditor.", chip: "PUT /v2/members" },
  { icon: "book", title: "Audit log", text: "Every allow and deny decision, append-only, with IDs that match API errors.", chip: "GET /v1/audit/events" },
  { icon: "box", title: "Evidence export", text: "Send a job's evidence only to destinations your policy approves.", chip: "evidence/exports" },
  { icon: "key", title: "Leases", text: "Reserve a provider's capacity. Each job under a lease is still escrowed.", chip: "POST /v2/leases" },
];

const CHECKS: { icon: IconName; by: string; title: string; text: string }[] = [
  { icon: "bot", by: "Person or agent", title: "Request", text: "Asks for a quote through the API, CLI or MCP." },
  { icon: "shield", by: "Platform", title: "Policy", text: "Your allowlists filter what can be quoted." },
  { icon: "gauge", by: "Vault contract", title: "Mandate", text: "Caps and approved services are enforced on chain." },
  { icon: "book", by: "Platform", title: "Audit", text: "The decision is logged, allowed or denied." },
];

/** P10 */
export default function EnterprisePage() {
  return (
    <div className="px">
      <PxHero
        eyebrow="Enterprise"
        title="Let teams and agents buy,"
        accent="within your rules."
        lede="Policy, roles and audit for organizations hiring independent AI services. In the API today, on testnet."
        actions={
          <>
            <a className="btn btn-primary btn-lg" href="/onboarding">Create an organization</a>
            <a className="btn btn-lg" href="/docs/trust-assumptions">Trust assumptions</a>
          </>
        }
      />

      <section className="px-section tight" aria-labelledby="h-controls">
        <PxHead id="h-controls" kicker="Controls" title="Everything an organization needs" />
        <div className="px-grid">
          {CONTROLS.map((c) => <PxCard key={c.title} icon={c.icon} title={c.title} chip={c.chip}>{c.text}</PxCard>)}
        </div>
      </section>

      <section className="px-section" aria-labelledby="h-checks">
        <PxHead id="h-checks" kicker="Enforcement" title="Every purchase passes the same checks" lede="People and agents go through one policy engine. No exceptions for either." />
        <ol className="px-steps four">
          {CHECKS.map((s, i) => (
            <li key={s.title}>
              <PxCard icon={s.icon} label={s.by} title={s.title}>{s.text}</PxCard>
              <span className="px-num" aria-hidden="true">{i + 1}</span>
            </li>
          ))}
        </ol>
      </section>

    </div>
  );
}
