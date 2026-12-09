import type { Metadata } from "next";
import { assuranceWords, CategoryCard, ServiceCard } from "@/components/marketplace";
import { ArrowIcon, PageHeader, StateBlock } from "@/components/ui";
import { CATEGORIES, families, isHireable, SERVICES, SNAPSHOT } from "@/lib/catalog";
import { utc } from "@/lib/format";

export const metadata: Metadata = {
  title: "Explore services",
  description: "Browse independent AI services by category, assurance and runtime. No account or wallet needed.",
};

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** P02: public marketplace. Plain GET filters, so every filtered view is a shareable link and Back keeps it. */
export default async function Marketplace({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const q = one(sp.q).trim().toLowerCase().slice(0, 120);
  const family = one(sp.family);
  const assurance = one(sp.assurance);
  const runtime = one(sp.runtime);
  const show = one(sp.show) === "all" ? "all" : "hireable";

  const allModes = [...new Set(SERVICES.flatMap((s) => s.profile?.assuranceModes ?? []))].sort();
  const allRuntimes = [...new Set(SERVICES.map((s) => s.runtimeTier ?? "provider-hosted"))].sort();

  const matchesText = (hay: string) => !q || hay.toLowerCase().includes(q);
  const services = SERVICES.filter((s) => {
    const c = s.category;
    const hay = [c.categoryId, c.displayName, c.description, ...c.capabilities.map((x) => `${x.capabilityId} ${x.description}`)].join(" ");
    return (
      matchesText(hay) &&
      (!family || c.categoryId.startsWith(`${family}.`)) &&
      (!assurance || (s.profile?.assuranceModes ?? []).includes(assurance)) &&
      (!runtime || (s.runtimeTier ?? "provider-hosted") === runtime)
    );
  });
  const notHireable = CATEGORIES.filter(
    (c) =>
      !isHireable(c) &&
      matchesText([c.categoryId, c.displayName, c.description].join(" ")) &&
      (!family || c.categoryId.startsWith(`${family}.`)),
  );

  const active = [
    q && { k: "q", label: `“${one(sp.q)}”` },
    family && { k: "family", label: family },
    assurance && { k: "assurance", label: assuranceWords(assurance) },
    runtime && { k: "runtime", label: `${runtime} runtime` },
  ].filter(Boolean) as { k: string; label: string }[];
  const without = (k: string) => {
    const p = new URLSearchParams();
    for (const [key, v] of Object.entries({ q: one(sp.q), family, assurance, runtime, show: show === "all" ? "all" : "" }))
      if (key !== k && v) p.set(key, v);
    const s = p.toString();
    return `/marketplace${s ? `?${s}` : ""}`;
  };
  const familyHref = (f: string) => {
    const p = new URLSearchParams();
    if (one(sp.q)) p.set("q", one(sp.q));
    if (f) p.set("family", f);
    if (assurance) p.set("assurance", assurance);
    if (runtime) p.set("runtime", runtime);
    if (show === "all") p.set("show", "all");
    const s = p.toString();
    return `/marketplace${s ? `?${s}` : ""}`;
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="Marketplace"
        title="Explore services"
        sub="Independent services across software, data, research, documents, compute, content and operations. Every listing shows its evidenced status, how delivery is evaluated and what it has actually settled. No account or wallet is needed to browse."
        actions={
          <>
            <a className="btn" href="/marketplace/compare">Compare</a>
            <a className="btn btn-primary" href="/app">Start a request <ArrowIcon /></a>
          </>
        }
      />

      <form className="stack" method="get" action="/marketplace" role="search" aria-label="Search services">
        <div className="search-bar">
          <label htmlFor="q" className="sr-only">Search by need or service</label>
          <input id="q" name="q" className="input" defaultValue={one(sp.q)} placeholder="Describe a need: normalize a CSV, extract invoice fields, research a market…" maxLength={120} />
          {family && <input type="hidden" name="family" value={family} />}
          <button className="btn" type="submit">Search</button>
        </div>
        <div className="row" style={{ gap: 12 }}>
          <div className="field" style={{ minWidth: 200 }}>
            <label htmlFor="assurance">Assurance</label>
            <select id="assurance" name="assurance" className="select" defaultValue={assurance}>
              <option value="">Any</option>
              {allModes.map((m) => <option key={m} value={m}>{assuranceWords(m)}</option>)}
            </select>
          </div>
          <div className="field" style={{ minWidth: 180 }}>
            <label htmlFor="runtime">Runtime</label>
            <select id="runtime" name="runtime" className="select" defaultValue={runtime}>
              <option value="">Any</option>
              {allRuntimes.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <div className="field" style={{ minWidth: 200 }}>
            <label htmlFor="show">Show categories</label>
            <select id="show" name="show" className="select" defaultValue={show}>
              <option value="hireable">Hireable services only</option>
              <option value="all">Also planned and not-yet-hireable</option>
            </select>
          </div>
          <button className="btn" type="submit" style={{ alignSelf: "flex-end" }}>Apply filters</button>
        </div>
      </form>

      <nav className="filter-chips" aria-label="Category families" style={{ marginTop: 24 }}>
        <a className="filter-chip" href={familyHref("")} aria-current={!family ? "true" : undefined}>All</a>
        {families().map((f) => (
          <a key={f.id} className="filter-chip" href={familyHref(f.id)} aria-current={family === f.id ? "true" : undefined}>
            {f.id}
          </a>
        ))}
      </nav>

      <div className="row-between" style={{ margin: "24px 0 16px" }}>
        <p className="muted small" aria-live="polite" style={{ margin: 0 }}>
          {services.length} service version{services.length === 1 ? "" : "s"}
          {active.length > 0 && " matching "}
          {active.map((a) => (
            <a key={a.k} className="chip" href={without(a.k)} style={{ marginLeft: 6, textDecoration: "none" }} aria-label={`Remove filter ${a.label}`}>
              {a.label} ✕
            </a>
          ))}
        </p>
        <p className="muted small" style={{ margin: 0 }}>
          Registry snapshot {utc(SNAPSHOT.takenAt)} · chain {SNAPSHOT.chainIds.join(", ")}
        </p>
      </div>

      {services.length === 0 ? (
        <StateBlock
          title="No hireable service matches these filters"
          action={<a className="btn" href="/marketplace">Clear all filters</a>}
        >
          Nothing was reserved or sent. Remove a filter to widen the search; the marketplace never swaps in a service with
          weaker assurance on its own.
        </StateBlock>
      ) : (
        <div className="grid-3">
          {services.map((s) => <ServiceCard key={s.id} s={s} />)}
        </div>
      )}

      {(show === "all" || q) && notHireable.length > 0 && (
        <section className="section" aria-labelledby="not-hireable">
          <h2 className="section-title" id="not-hireable">Not hireable yet</h2>
          <p className="section-sub">
            These categories have reviewed code but no published, qualified service on testnet, or are still planned. They
            cannot be quoted or funded.
          </p>
          <div className="grid-3">
            {notHireable.map((c) => <CategoryCard key={c.categoryId} c={c} />)}
          </div>
        </section>
      )}
      {show !== "all" && !q && (
        <p className="muted small" style={{ marginTop: 32 }}>
          {CATEGORIES.filter((c) => !isHireable(c)).length} further categories are planned or not hireable yet.{" "}
          <a href={`${without("show")}${without("show").includes("?") ? "&" : "?"}show=all`} style={{ color: "var(--emerald-300)" }}>
            Show them
          </a>
        </p>
      )}
    </div>
  );
}
