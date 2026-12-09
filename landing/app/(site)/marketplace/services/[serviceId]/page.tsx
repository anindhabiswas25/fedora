import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { assuranceWords, ObservedHistory, providerHref } from "@/components/marketplace";
import { SchemaView } from "@/components/schema-view";
import { Amount, ArrowIcon, Crumbs, Hash, KV, Notice, PageHeader, Section, StatusBadge, TestnetNotice } from "@/components/ui";
import { isHireable, LAST_QUOTED_TERMS, SERVICES, service } from "@/lib/catalog";
import { utc } from "@/lib/format";

type P = Promise<{ serviceId: string }>;

export function generateStaticParams() {
  return SERVICES.map((s) => ({ serviceId: s.id }));
}

export async function generateMetadata({ params }: { params: P }): Promise<Metadata> {
  const s = service((await params).serviceId);
  return s ? { title: `${s.category.displayName} v${s.version}`, description: s.category.description } : { title: "Unknown service" };
}

const RUNTIME_WORDS: Record<string, string> = {
  external: "Provider-hosted: your inputs leave Fedora and run on the provider's own infrastructure.",
  managed: "Managed: runs in a Fedora-operated sandbox.",
  private: "Customer-hosted: runs only through your organization's gateway.",
};

/** P04: decide whether one service version meets a real need. Order follows UX PRD §5.1. */
export default async function ServicePage({ params }: { params: P }) {
  const s = service((await params).serviceId);
  if (!s) notFound();
  const c = s.category;
  const p = s.profile;
  const hireable = isHireable(c) && s.status === "ACTIVE";
  const requestHref = `/app?next=${encodeURIComponent(`request/new?category=${c.categoryId}`)}`;

  return (
    <div className="page">
      <Crumbs items={[{ href: "/marketplace", label: "Explore" }, { href: `/marketplace/categories/${c.categoryId}`, label: c.displayName }, { label: `v${s.version}` }]} />
      <PageHeader
        eyebrow={<span className="mono-sm">{c.categoryId} · v{s.version}</span>}
        title={c.displayName}
        sub={c.description}
        actions={
          <>
            <a className="btn" href={`/marketplace/compare?ids=${s.id}`}>Compare</a>
            {hireable ? (
              <a className="btn btn-primary" href={requestHref}>Request this service <ArrowIcon /></a>
            ) : (
              <span className="btn" aria-disabled="true">Not hireable</span>
            )}
          </>
        }
      />

      <div className="split">
        <div style={{ minWidth: 0 }}>
          {!hireable && (
            <Notice tone="warn" title="This version cannot take new jobs.">Existing jobs keep the terms they were funded under.</Notice>
          )}

          <Section id="outcome" title="What you get">
            <ul className="stack-sm" style={{ margin: 0, paddingLeft: 20, color: "var(--fg-secondary)", fontSize: 15 }}>
              {c.capabilities.map((cap) => (
                <li key={cap.capabilityId}>
                  {cap.description} <span className="mono-sm">({cap.capabilityId})</span>
                </li>
              ))}
            </ul>
            {p && p.requiredArtifacts.length > 0 && (
              <p className="prose-p" style={{ marginTop: 16 }}>
                Every delivery must include: {p.requiredArtifacts.map((a, i) => <span key={a}>{i > 0 && ", "}<code className="mono-sm">{a}</code></span>)}.
                Files are hashed into an evidence manifest whose hash is committed on chain before evaluation.
              </p>
            )}
          </Section>

          <Section id="price" title="Price and deadlines">
            <p className="prose-p">
              The price is fixed only by a quote the provider signs for your exact request. Nothing is reserved until you
              authorize that quote. For reference, the last Aevum smoke runs were quoted at{" "}
              <Amount baseUnits={LAST_QUOTED_TERMS.totalBaseUnits} /> per job: worker <Amount baseUnits={LAST_QUOTED_TERMS.workerBaseUnits} />,
              evaluator <Amount baseUnits={LAST_QUOTED_TERMS.evaluatorBaseUnits} />, platform <Amount baseUnits={LAST_QUOTED_TERMS.platformBaseUnits} />{" "}
              (<a href={`/docs/${LAST_QUOTED_TERMS.evidence}`} style={{ color: "var(--emerald-300)" }}>evidence</a>).
            </p>
            <p className="prose-p">
              The quote states the delivery deadline and the review deadline in chain time. If the provider misses the
              delivery deadline, anyone can expire the job on chain and the full reservation returns to your vault.
            </p>
            <TestnetNotice />
          </Section>

          <Section id="evaluation" title="How delivery is evaluated">
            {p ? (
              <>
                <p className="prose-p">{p.description}</p>
                <KV
                  rows={[
                    ["Profile", <span key="p" className="mono-sm">{p.profileId}@{p.version}</span>],
                    ["Assurance", p.assuranceModes.map(assuranceWords).join(", ")],
                    ["Profile status", <StatusBadge key="s" status={(p.registryStatus ?? p.codeStatus).toUpperCase()} />],
                    ["Qualification", p.qualification.minCases !== undefined ? `At least ${p.qualification.minCases} known-answer cases, ${p.qualification.minRepeats ?? 1} repeat(s) each` : "Per profile"],
                    ["Profile hash", <Hash key="h" value={p.hash} />],
                  ]}
                />
                <p className="muted small" style={{ marginTop: 12 }}>
                  Accepted delivery means the work met the agreed checks. It is separate from what the work found: a valid
                  report that finds defects is accepted work. Qualification is scoped evidence, not a guarantee.{" "}
                  <a href={`/trust/passports/${s.id}`} style={{ color: "var(--emerald-300)" }}>Qualification details</a>
                </p>
              </>
            ) : (
              <p className="prose-p">No reviewed profile is recorded for this category.</p>
            )}
          </Section>

          {p && (
            <Section id="inputs" title="What you provide" sub="Read from the profile's pinned input schema. The request form in your workspace is generated from the same schema, and the server validates it again.">
              <div className="card"><SchemaView schema={p.inputSchema} /></div>
            </Section>
          )}

          <Section id="data" title="Data handling and runtime">
            <KV
              rows={[
                ["Runtime", RUNTIME_WORDS[s.runtimeTier ?? ""] ?? "Provider-hosted (v1 service; runtime tier not recorded)."],
                ["Risk tiers", c.allowedRiskTiers.join(", ")],
                ["Data classes", "You choose a data class per request; services refuse classes above their declared maximum, and your workspace policy can narrow it further."],
                ["Retention", "Evidence files are stored by Fedora for the job and served only through short-lived, audited links to the job's parties."],
              ]}
            />
            <p className="muted small" style={{ marginTop: 12 }}>Runtime models describe where work runs. They are not equivalent security guarantees.</p>
          </Section>

          <Section id="history" title="Performance and history">
            <p className="prose-p"><ObservedHistory categoryId={c.categoryId} />.</p>
            <a className="btn btn-ghost" href={`/marketplace/categories/${c.categoryId}#history`}>Settlement transactions <ArrowIcon /></a>
          </Section>
        </div>

        <aside className="sticky-side stack" aria-label="Service summary">
          <div className="card stack">
            <div className="row-between"><span className="muted small">Status</span><StatusBadge status={c.label} /></div>
            <KV
              rows={[
                ["Provider", <a key="p" href={providerHref(s.operator)} style={{ color: "var(--fg-default)" }}>{s.operator}</a>],
                ["Affiliation", "First-party reference provider (operated by the Fedora team)"],
                ["Version", `v${s.version} · schema ${s.schemaVersion}`],
                ["Published", utc(s.publishedAt)],
                ["Version hash", <Hash key="h" value={s.serviceVersionHash} />],
              ]}
            />
            {hireable ? (
              <a className="btn btn-primary" href={requestHref}>Request this service <ArrowIcon /></a>
            ) : (
              <span className="btn" aria-disabled="true">Not hireable</span>
            )}
            <p className="muted small" style={{ margin: 0 }}>You can read everything here without an account. Signing in is needed only to request a quote.</p>
          </div>
        </aside>
      </div>
    </div>
  );
}
