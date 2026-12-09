import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { assuranceWords, ObservedHistory, ServiceCard } from "@/components/marketplace";
import { ArrowIcon, Crumbs, Notice, PageHeader, Section, StateBlock, StatusBadge, TxLink } from "@/components/ui";
import { CATEGORIES, category, isHireable, profile, servicesIn, settledIn } from "@/lib/catalog";
import { utc } from "@/lib/format";

type P = Promise<{ categoryId: string }>;

export function generateStaticParams() {
  return CATEGORIES.map((c) => ({ categoryId: c.categoryId }));
}

export async function generateMetadata({ params }: { params: P }): Promise<Metadata> {
  const c = category((await params).categoryId);
  return c ? { title: c.displayName, description: c.description } : { title: "Unknown category" };
}

/** P03: one capability family, what it evaluates and its limits, and the services in it. */
export default async function CategoryPage({ params }: { params: P }) {
  const c = category((await params).categoryId);
  if (!c) notFound();
  const services = servicesIn(c.categoryId);
  const hireable = isHireable(c);
  const profiles = c.profiles.map((ref) => profile(ref.split("@")[0] ?? ref)).filter((p) => p !== undefined);
  const settled = settledIn(c.categoryId);

  return (
    <div className="page">
      <Crumbs items={[{ href: "/marketplace", label: "Explore" }, { label: c.displayName }]} />
      <PageHeader
        eyebrow={<span className="mono-sm">{c.categoryId}</span>}
        title={c.displayName}
        sub={c.description}
        actions={<StatusBadge status={c.label} />}
      />

      {!hireable && (
        <Notice tone="warn" title={c.label === "PLANNED" ? "Planned category." : "Not hireable yet."}>
          This category cannot be quoted or funded today. No provider, quote or price is shown for it.
          {c.missingGates.length > 0 && <> Still missing: {c.missingGates.join("; ")}.</>}
        </Notice>
      )}

      <Section id="services" title="Services" sub={hireable ? "Published, qualified service versions you can request now." : undefined}>
        {services.length ? (
          <div className="grid-3">{services.map((s) => <ServiceCard key={s.id} s={s} />)}</div>
        ) : (
          <StateBlock title="No published service in this category" action={<a className="btn" href="/marketplace">Back to Explore</a>}>
            Providers can build one with the profile plugin SDK.{" "}
            <a href="/developers" style={{ color: "var(--emerald-300)" }}>Become a provider</a>
          </StateBlock>
        )}
      </Section>

      <Section id="capabilities" title="Capabilities">
        <div className="grid-2">
          {c.capabilities.map((cap) => (
            <div className="card card-tight" key={cap.capabilityId}>
              <div className="mono-sm" style={{ color: "var(--fg-default)" }}>{cap.capabilityId}</div>
              <p className="card-text" style={{ marginTop: 6 }}>{cap.description}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section id="evaluation" title="How delivery is evaluated" sub="Each profile version is immutable; a change to its schemas, verifier or gold set is a new version.">
        {profiles.length === 0 ? (
          <StateBlock title="No reviewed evaluation profile yet" />
        ) : (
          <div className="stack">
            {profiles.map((p) => (
              <div className="card" key={p.profileId}>
                <div className="row-between">
                  <div className="mono-sm" style={{ color: "var(--fg-default)" }}>{p.profileId}@{p.version}</div>
                  <StatusBadge status={(p.registryStatus ?? p.codeStatus).toUpperCase()} />
                </div>
                <p className="card-text" style={{ marginTop: 8 }}>{p.description}</p>
                <div className="row" style={{ marginTop: 12 }}>
                  {p.assuranceModes.map((m) => <span key={m} className="chip">{assuranceWords(m)}</span>)}
                  <span className="chip">max risk {p.maxRisk}</span>
                  {p.qualification.minCases !== undefined && <span className="chip">qualifies on ≥{p.qualification.minCases} gold cases</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section id="history" title="Settled on Aevum testnet" sub="Every row is a real job whose final state is on chain. Counts are small; they show the path works, not a reliability rate.">
        {settled.length === 0 ? (
          <StateBlock title="Not enough delivery history">No job in this category has settled on Aevum.</StateBlock>
        ) : (
          <div className="table-wrap">
            <table className="dtable">
              <caption><ObservedHistory categoryId={c.categoryId} /></caption>
              <thead><tr><th scope="col">Outcome</th><th scope="col" className="num">Jobs</th><th scope="col">Last final transaction</th><th scope="col">When</th></tr></thead>
              <tbody>
                {settled.map((j) => (
                  <tr key={j.status}>
                    <td><StatusBadge status={j.status} /></td>
                    <td className="num">{j.count}</td>
                    <td><TxLink hash={j.lastFinalTx} /></td>
                    <td className="muted">{j.lastFinalAt ? utc(j.lastFinalAt) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(c.registryEvidence || c.codeEvidence) && (
          <p className="muted small" style={{ marginTop: 12 }}>Evidence: {c.registryEvidence ?? c.codeEvidence}</p>
        )}
      </Section>

      <div style={{ marginTop: 48 }}>
        <a className="btn btn-ghost" href="/marketplace">Back to Explore <ArrowIcon /></a>
      </div>
    </div>
  );
}
