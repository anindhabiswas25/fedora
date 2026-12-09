import type { ReactNode } from "react";
import { Markdown, outline } from "@/lib/markdown";
import {
  apiOperations,
  type DocPage,
  href,
  load,
  neighbours,
  resolverFor,
  SECTIONS,
  search,
  sortedReleases,
} from "@/lib/docs-site";

/** The docs shell: sidebar, article and the "On this page" list. */
export function DocsShell({ current, toc, children }: { current: DocPage | null; toc: { id: string; text: string }[]; children: ReactNode }) {
  return (
    <div className="dx">
      <aside className="dx-side" aria-label="Documentation">
        <form className="dx-search" action="/docs" method="get" role="search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input name="q" type="search" placeholder="Search docs…" aria-label="Search the documentation" />
        </form>
        <nav className="dx-nav">
          {SECTIONS.map((s) => (
            <div key={s.id} className="dx-group">
              <div className="dx-label">{s.title}</div>
              {s.pages.map((p) => {
                const active = current && (p.slug === current.slug || (p.kind === "releases" && current.kind === "release"));
                return (
                  <a key={p.slug} href={href(p)} className="dx-link" aria-current={active ? "page" : undefined}>
                    {p.title}
                  </a>
                );
              })}
            </div>
          ))}
        </nav>
        <details className="dx-menu">
          <summary>All pages</summary>
          <nav>
          {SECTIONS.map((s) => (
            <div key={s.id} className="dx-group">
              <div className="dx-label">{s.title}</div>
              {s.pages.map((p) => {
                const active = current && (p.slug === current.slug || (p.kind === "releases" && current.kind === "release"));
                return (
                  <a key={p.slug} href={href(p)} className="dx-link" aria-current={active ? "page" : undefined}>
                    {p.title}
                  </a>
                );
              })}
            </div>
          ))}
          </nav>
        </details>
      </aside>
      <article className="dx-main">{children}</article>
      <nav className="dx-toc" aria-label="On this page">
        {toc.length > 0 && (
          <>
            <div className="dx-label">On this page</div>
            {toc.map((t) => <a key={t.id} href={`#${t.id}`}>{t.text}</a>)}
          </>
        )}
      </nav>
    </div>
  );
}

function Head({ kicker, title, lede }: { kicker: string; title: string; lede?: string }) {
  return (
    <header className="dx-head">
      <span className="dx-kicker">{kicker}</span>
      <h1>{title}</h1>
      {lede && <p className="dx-lede">{lede}</p>}
    </header>
  );
}

function Card({ title, text, to, small }: { title: string; text: string; to: string; small?: boolean }) {
  return (
    <a className={`dx-card${small ? " sm" : ""}`} href={to}>
      <span className="dx-card-title">{title}</span>
      <span className="dx-card-text">{text}</span>
    </a>
  );
}

function PrevNext({ slug }: { slug: string }) {
  const { prev, next } = neighbours(slug);
  if (!prev && !next) return null;
  return (
    <nav className="dx-pn" aria-label="Previous and next">
      {prev ? (
        <a href={href(prev)} className="dx-pn-a"><span>← Previous</span><b>{prev.title}</b></a>
      ) : <span />}
      {next ? (
        <a href={href(next)} className="dx-pn-a next"><span>Next →</span><b>{next.title}</b></a>
      ) : <span />}
    </nav>
  );
}

const WELCOME_TOC = [{ id: "get-started", text: "Get started" }, { id: "go-further", text: "Go further" }];

function Welcome({ page }: { page: DocPage }) {
  const d = load(page);
  return (
    <DocsShell current={page} toc={WELCOME_TOC}>
      <Head kicker={page.section} title={d.title} lede={d.lede} />
      <div className="dx-body"><Markdown source={d.body} resolveLink={resolverFor(page)} /></div>
      <h2 className="dx-h2" id="get-started">Get started</h2>
      <div className="dx-grid two">
        <Card to="/docs/first-job" title="Hire your first service" text="Pick a service, get a fixed quote, fund it from your vault and read the receipt. Pay only for accepted work." />
        <Card to="/docs/provider-guide" title="Become a provider" text="Register a service, qualify it on your own worker, sign quotes and get paid when the evaluator accepts." />
      </div>
      <div className="dx-grid three">
        <Card small to="/docs/mandates" title="For buyers" text="Keep funds in your own vault and let agents spend only within capped mandates." />
        <Card small to="/docs/human-review" title="For evaluators" text="Check evidence against a profile or review subjective work, and sign the verdict." />
        <Card small to="/docs/sdks" title="For developers" text="One public API, provider and buyer SDKs, a CLI and an MCP adapter for agents." />
      </div>
      <h2 className="dx-h2" id="go-further">Go further</h2>
      <div className="dx-grid two">
        <Card to="/docs/architecture" title="Architecture" text="How the generic job core, category plugins and the contracts fit together." />
        <Card to="/docs/api" title="Build on Fedora" text="Every REST endpoint, the buyer and provider flows, and the signed message types." />
      </div>
      <PrevNext slug={page.slug} />
    </DocsShell>
  );
}

function ApiReference() {
  const ops = apiOperations();
  const tags = [...new Set(ops.map((o) => o.tag || "other"))];
  return (
    <div className="md">
      <p>
        Generated from <code>docs/openapi.yaml</code>, which the API exports from its own route schemas. Amounts are
        integer base-unit strings. Every mutation needs an <code>Idempotency-Key</code> header. All routes except sign-in
        need a bearer token; a person in several organizations picks one with the <code>Fedora-Org</code> header.{" "}
        <code>/v1</code> is served unchanged beside <code>/v2</code>.
      </p>
      {tags.map((t) => (
        <section key={t}>
          <h2 id={t}>{t}</h2>
          <table>
            <thead><tr><th scope="col">Method</th><th scope="col">Path</th><th scope="col">What it does</th></tr></thead>
            <tbody>
              {ops.filter((o) => (o.tag || "other") === t).map((o) => (
                <tr key={`${o.method} ${o.path}`}>
                  <td><code>{o.method}</code></td>
                  <td><code>{o.path}</code>{o.public && <> <em>(no token)</em></>}</td>
                  <td>{o.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}

function Releases() {
  return (
    <div className="dx-rows">
      {sortedReleases().map((r) => {
        const m = /^(.{1,14}?):\s+(.*)$/.exec(r.title);
        return (
          <a key={r.slug} href={href(r)} className="dx-row">
            <span className="dx-row-tag">{m ? m[1] : "Report"}</span>
            <span>{m ? m[2] : r.title}</span>
          </a>
        );
      })}
    </div>
  );
}

/** Any documentation page. */
export function DocView({ page }: { page: DocPage }) {
  if (page.slug === "") return <Welcome page={page} />;
  const d = load(page);
  const isApi = page.kind === "api";
  const toc = isApi
    ? [...new Set(apiOperations().map((o) => o.tag || "other"))].map((t) => ({ id: t, text: t }))
    : page.kind === "releases" ? [] : outline(d.body);
  const kicker = page.kind === "release" ? "Release report" : page.section;
  return (
    <DocsShell current={page} toc={toc.length > 1 ? toc : []}>
      <Head kicker={kicker} title={d.title} lede={d.lede} />
      <div className="dx-body">
        {isApi ? <ApiReference /> : page.kind === "releases" ? <Releases /> : <Markdown source={d.body} resolveLink={resolverFor(page)} />}
      </div>
      {page.kind !== "site" && page.file && <p className="dx-source">Source <code>docs/{page.file}</code></p>}
      {page.kind === "release" ? (
        <nav className="dx-pn"><a className="dx-pn-a" href="/docs/release-evidence"><span>← Back</span><b>All release reports</b></a><span /></nav>
      ) : <PrevNext slug={page.slug} />}
    </DocsShell>
  );
}

export function SearchView({ q }: { q: string }) {
  const hits = search(q);
  return (
    <DocsShell current={null} toc={[]}>
      <Head kicker="Search" title={`Results for “${q}”`} lede={`${hits.length} ${hits.length === 1 ? "page" : "pages"} mention it.`} />
      <div className="dx-rows">
        {hits.map((p) => (
          <a key={p.slug} href={href(p)} className="dx-row">
            <span className="dx-row-tag">{p.kind === "release" ? "Report" : p.section}</span>
            <span>{p.title}</span>
          </a>
        ))}
      </div>
    </DocsShell>
  );
}
