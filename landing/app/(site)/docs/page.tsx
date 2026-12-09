import type { Metadata } from "next";
import { ArrowIcon, PageHeader, StateBlock } from "@/components/ui";
import { DOCS, readDoc } from "@/lib/docs";

export const metadata: Metadata = { title: "Documentation", description: "Buyer, provider, evaluator and API documentation, from the repository itself." };

type SP = Promise<Record<string, string | string[] | undefined>>;

const QUICKSTARTS = [
  { role: "Buyers", text: "Browse services, then request a quote from your workspace. Funding needs a vault and a capped mandate.", href: "/how-it-works#quote" },
  { role: "Buyer agents", text: "The same API and the MCP adapter. Agents propose; only a scoped signer under a mandate moves money.", href: "/docs/api" },
  { role: "Providers", text: "Wrap your existing service with the provider SDK, qualify against a profile, then publish.", href: "/docs/provider-guide" },
  { role: "Evaluators and reviewers", text: "Register a key for a profile, or review subjective work by signing a verdict with your wallet.", href: "/docs/adr/012-human-review" },
];

/** P11: searchable docs. Search is a GET over titles and text, so it works without JavaScript. */
export default async function DocsIndex({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const q = (Array.isArray(sp.q) ? sp.q[0] : sp.q)?.trim().slice(0, 80) ?? "";
  const ql = q.toLowerCase();
  const hits = q
    ? DOCS.filter((d) => d.title.toLowerCase().includes(ql) || (d.file.endsWith(".md") && readDoc(d).toLowerCase().includes(ql)))
    : [];
  const groups = [...new Set(DOCS.map((d) => d.group))];

  return (
    <div className="page">
      <PageHeader
        eyebrow="Documentation"
        title="Docs"
        sub="Everything here is read from the repository at build time: the same provider guide, trust assumptions, decisions and release reports the engineers work from."
      />
      <form role="search" method="get" action="/docs" className="search-bar" style={{ marginBottom: 32 }}>
        <label htmlFor="docs-q" className="sr-only">Search the docs</label>
        <input id="docs-q" name="q" className="input" defaultValue={q} placeholder="Search: mandate, refund, sealed inputs, reviewer…" maxLength={80} />
        <button className="btn" type="submit">Search</button>
      </form>

      {q ? (
        <section aria-live="polite">
          <p className="muted small">{hits.length} document{hits.length === 1 ? "" : "s"} mention “{q}”. <a href="/docs" style={{ color: "var(--emerald-300)" }}>Clear</a></p>
          {hits.length === 0 ? (
            <StateBlock title="No document matches">Try a shorter word, or browse the sections below.</StateBlock>
          ) : (
            <div className="grid-2">
              {hits.map((d) => (
                <a key={d.slug} className="card card-link" href={`/docs/${d.slug}`}>
                  <span className="eyebrow">{d.group}</span>
                  <span className="card-title">{d.title}</span>
                </a>
              ))}
            </div>
          )}
        </section>
      ) : (
        <>
          <section className="section" aria-labelledby="qs">
            <h2 className="section-title" id="qs">Quickstarts by role</h2>
            <div className="grid-4" style={{ marginTop: 16 }}>
              {QUICKSTARTS.map((x) => (
                <a key={x.role} className="card card-link" href={x.href}>
                  <span className="card-title">{x.role}</span>
                  <span className="card-text">{x.text}</span>
                  <span className="card-foot" style={{ color: "var(--fg-default)" }}>Start <ArrowIcon /></span>
                </a>
              ))}
            </div>
          </section>
          {groups.map((g) => (
            <section key={g} className="section" aria-labelledby={`g-${g}`}>
              <h2 className="section-title" id={`g-${g}`}>{g}</h2>
              <div className="grid-3" style={{ marginTop: 16 }}>
                {DOCS.filter((d) => d.group === g).map((d) => (
                  <a key={d.slug} className="card card-link card-tight" href={`/docs/${d.slug}`}>
                    <span className="card-title" style={{ fontSize: 15 }}>{d.title}</span>
                    {d.audience && <span className="muted small">{d.audience}</span>}
                  </a>
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
