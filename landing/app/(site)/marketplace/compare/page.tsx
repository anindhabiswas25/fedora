import type { Metadata } from "next";
import { assuranceWords, ObservedHistory } from "@/components/marketplace";
import { ArrowIcon, Crumbs, Notice, PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { isHireable, SERVICES, service } from "@/lib/catalog";

export const metadata: Metadata = { title: "Compare services" };

type SP = Promise<Record<string, string | string[] | undefined>>;

/** P06: up to three offerings side by side. Differences in scope and assurance are flagged, no winner is picked. */
export default async function Compare({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const raw = Array.isArray(sp.ids) ? sp.ids.join(",") : (sp.ids ?? "");
  const ids = [...new Set(raw.split(",").map((x) => x.trim()).filter(Boolean))].slice(0, 3);
  const picked = ids.map((id) => service(id)).filter((s) => s !== undefined);
  const unknown = ids.length - picked.length;

  const toggle = (id: string) => {
    const next = picked.some((p) => p.id === id) ? picked.filter((p) => p.id !== id).map((p) => p.id) : [...picked.map((p) => p.id), id].slice(0, 3);
    return next.length ? `/marketplace/compare?ids=${next.join(",")}` : "/marketplace/compare";
  };

  const categoriesDiffer = new Set(picked.map((p) => p.categoryId)).size > 1;
  const profilesDiffer = new Set(picked.map((p) => p.profile?.profileId)).size > 1;

  const rows: [string, (s: (typeof picked)[number]) => React.ReactNode][] = [
    ["Category", (s) => <span className="mono-sm">{s.categoryId}</span>],
    ["Status", (s) => <StatusBadge status={s.category.label} />],
    ["Outcome", (s) => s.category.capabilities.map((c) => c.description).join(" ")],
    ["Price basis", () => "Fixed per signed quote, per job"],
    ["Evaluation profile", (s) => (s.profile ? <span className="mono-sm">{s.profile.profileId}@{s.profile.version}</span> : "Unknown")],
    ["Assurance", (s) => (s.profile?.assuranceModes ?? []).map(assuranceWords).join(", ") || "Unknown"],
    ["Required artifacts", (s) => s.profile?.requiredArtifacts.join(", ") || "Unknown"],
    ["Runtime", (s) => s.runtimeTier ?? "provider-hosted"],
    ["Risk tiers", (s) => s.category.allowedRiskTiers.join(", ")],
    ["Provider", (s) => `${s.operator} (first-party)`],
    ["History", (s) => <ObservedHistory categoryId={s.categoryId} />],
    ["Request", (s) => (isHireable(s.category) ? <a className="btn btn-sm btn-primary" href={`/marketplace/services/${s.id}`}>Open <ArrowIcon /></a> : "Not hireable")],
  ];

  return (
    <div className="page">
      <Crumbs items={[{ href: "/marketplace", label: "Explore" }, { label: "Compare" }]} />
      <PageHeader title="Compare services" sub="Choose up to three. The table shows how scope, evaluation and runtime differ; it does not rank them." />

      <fieldset className="fs-group" style={{ marginBottom: 24 }}>
        <legend>Services to compare ({picked.length} of 3)</legend>
        <div className="filter-chips">
          {SERVICES.map((s) => {
            const on = picked.some((p) => p.id === s.id);
            const disabled = !on && picked.length >= 3;
            return disabled ? (
              <span key={s.id} className="filter-chip" aria-disabled="true" style={{ opacity: 0.45 }}>{s.category.displayName}</span>
            ) : (
              <a key={s.id} className="filter-chip" href={toggle(s.id)} aria-pressed={on}>{on ? "✓ " : ""}{s.category.displayName}</a>
            );
          })}
        </div>
      </fieldset>

      {unknown > 0 && <Notice tone="warn">{unknown} of the requested services are not in the catalog and were left out.</Notice>}

      {picked.length < 2 ? (
        <StateBlock title="Pick at least two services">Use the chips above. Your choice is kept in the link, so you can share it.</StateBlock>
      ) : (
        <>
          {(categoriesDiffer || profilesDiffer) && (
            <div style={{ marginBottom: 16 }}>
              <Notice tone="warn" title="These are not substitutes.">
                They belong to different categories or are evaluated by different profiles, so the same price would buy
                different work and different assurance.
              </Notice>
            </div>
          )}
          <div className="table-wrap">
            <table className="dtable">
              <thead>
                <tr><th scope="col"><span className="sr-only">Attribute</span></th>{picked.map((s) => <th key={s.id} scope="col" style={{ color: "var(--fg-default)" }}>{s.category.displayName} v{s.version}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map(([label, cell]) => (
                  <tr key={label}><th scope="row" style={{ verticalAlign: "top" }}>{label}</th>{picked.map((s) => <td key={s.id}>{cell(s)}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
