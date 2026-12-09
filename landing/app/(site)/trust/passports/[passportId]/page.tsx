import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { assuranceWords } from "@/components/marketplace";
import { Crumbs, Hash, KV, Notice, PageHeader, Section, StatusBadge } from "@/components/ui";
import { SERVICES, service } from "@/lib/catalog";
import { utc } from "@/lib/format";

type P = Promise<{ passportId: string }>;

export function generateStaticParams() {
  return SERVICES.map((s) => ({ passportId: s.id }));
}

export const metadata: Metadata = { title: "Qualification" };

/**
 * P07: scope-specific qualification evidence for one service version. The public sees what the profile
 * requires and its evidenced status; the run report itself is provider- and platform-only in the API
 * (GET /v2/qualifications/{id}), so it is not shown here.
 */
export default async function Passport({ params }: { params: P }) {
  const s = service((await params).passportId);
  if (!s) notFound();
  const p = s.profile;
  return (
    <div className="page-narrow">
      <Crumbs items={[{ href: "/marketplace", label: "Explore" }, { href: `/marketplace/services/${s.id}`, label: s.category.displayName }, { label: "Qualification" }]} />
      <PageHeader eyebrow="Qualification" title={`${s.category.displayName} v${s.version}`} sub="What this version was assessed against, by whom, and what that does and does not prove." />

      <Notice tone="info" title="Scoped evidence, not a certification.">
        Qualification shows the version passed the profile's known-answer cases at the time it was assessed. It does not
        guarantee any future delivery; every job is evaluated on its own evidence.
      </Notice>

      <Section id="scope" title="Scope">
        <KV
          rows={[
            ["Service version", <Hash key="v" value={s.serviceVersionHash} />],
            ["Status", <StatusBadge key="s" status={s.status} />],
            ["Published", utc(s.publishedAt)],
            ["Profile", p ? <span key="p" className="mono-sm">{p.profileId}@{p.version}</span> : "Unknown"],
            ["Profile hash", <Hash key="h" value={p?.hash} />],
            ["Assessor", "The platform qualification runner, replaying the profile's gold set against the provider"],
            ["Method", p ? p.assuranceModes.map(assuranceWords).join(", ") : "Unknown"],
            ["Sample", p?.qualification.minCases !== undefined ? `At least ${p.qualification.minCases} gold cases × ${p.qualification.minRepeats ?? 1} repeat(s)` : "Unknown"],
            ["Gold set", <Hash key="g" value={(p?.qualification.goldSetHash as string | undefined) ?? null} />],
            ["Expiry", "Set per run (default 30 days); a new service version always needs a new run"],
          ]}
        />
      </Section>

      <Section id="limits" title="Limits">
        <ul className="stack-sm" style={{ margin: 0, paddingLeft: 20, color: "var(--fg-secondary)", fontSize: 15 }}>
          <li>Gold cases are known-answer fixtures. Real inputs can differ.</li>
          <li>The gold cases are published with the profile&apos;s reviewed code, so a provider can see them in advance. They prove the integration and the verifier path; they are not a hidden benchmark.</li>
          <li>Evidence provenance: profile code and gold set are <strong>platform-reviewed</strong>; the run is <strong>platform-assessed</strong>; settled jobs are <strong>chain-recorded</strong>.</li>
          <li>The full run report is visible only to the provider and the platform.</li>
        </ul>
        {p?.evidence && <p className="muted small" style={{ marginTop: 12 }}>Profile evidence: {p.evidence}</p>}
      </Section>
    </div>
  );
}
