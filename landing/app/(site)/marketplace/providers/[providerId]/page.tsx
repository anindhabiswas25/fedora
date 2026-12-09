import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ServiceCard } from "@/components/marketplace";
import { Crumbs, KV, Notice, PageHeader, Section } from "@/components/ui";
import { PROVIDERS, provider } from "@/lib/catalog";

type P = Promise<{ providerId: string }>;

export function generateStaticParams() {
  return PROVIDERS.map((p) => ({ providerId: p.id }));
}

export async function generateMetadata({ params }: { params: P }): Promise<Metadata> {
  const p = provider((await params).providerId);
  return { title: p ? `Provider: ${p.name}` : "Unknown provider" };
}

/** P05: who operates the offerings, and exactly how much of that identity has been checked. */
export default async function ProviderPage({ params }: { params: P }) {
  const p = provider((await params).providerId);
  if (!p) notFound();
  const categories = [...new Set(p.services.map((s) => s.categoryId))];
  return (
    <div className="page">
      <Crumbs items={[{ href: "/marketplace", label: "Explore" }, { label: p.name }]} />
      <PageHeader eyebrow="Provider" title={p.name} sub={`${p.services.length} published service version(s) across ${categories.length} categories.`} />

      <Notice tone="info" title="First-party reference provider.">
        This provider is operated by the Fedora team to prove each category end to end. No independent provider has
        integrated yet. Its endpoint ownership was verified by an HTTPS challenge; that proves control of a domain, not a
        legal identity.
      </Notice>

      <Section id="identity" title="Identity and checks">
        <KV
          rows={[
            ["Registered name", `${p.name} (as the organization registered it)`],
            ["Affiliation", "First-party (Fedora team)"],
            ["Endpoint ownership", "Verified by an HTTPS challenge served from the endpoint's own origin"],
            ["Legal identity", "Not verified; Fedora runs no KYC"],
            ["Payouts", "To the payout address fixed in each signed quote; pull-based claims from JobEscrow"],
          ]}
        />
      </Section>

      <Section id="services" title="Services">
        <div className="grid-3">{p.services.map((s) => <ServiceCard key={s.id} s={s} />)}</div>
      </Section>
    </div>
  );
}
