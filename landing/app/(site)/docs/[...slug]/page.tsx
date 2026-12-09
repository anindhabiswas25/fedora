import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Crumbs, Notice } from "@/components/ui";
import { apiOperations, DOCS, doc, readDoc, resolverFor } from "@/lib/docs";
import { Markdown, outline } from "@/lib/markdown";

type P = Promise<{ slug: string[] }>;

export function generateStaticParams() {
  return DOCS.map((d) => ({ slug: d.slug.split("/") }));
}

export async function generateMetadata({ params }: { params: P }): Promise<Metadata> {
  const d = doc((await params).slug.join("/"));
  return { title: d ? d.title : "Not found" };
}

/** Long groups (release reports, decisions) collapse to a count unless the reader is inside them. */
const LONG_GROUPS = new Set(["Release reports", "Decisions"]);

function DocsNav({ current }: { current: string }) {
  const groups = [...new Set(DOCS.map((d) => d.group))];
  const currentGroup = doc(current)?.group;
  return (
    <nav className="docs-nav" aria-label="Documentation">
      <a href="/docs">All docs</a>
      {groups.map((g) => {
        const all = DOCS.filter((d) => d.group === g);
        const collapsed = LONG_GROUPS.has(g) && g !== currentGroup;
        return (
          <div key={g} style={{ display: "contents" }}>
            <div className="grp">{g}</div>
            {collapsed ? (
              <a href={`/docs#g-${g}`}>{all.length} documents</a>
            ) : (
              all.map((d) => (
                <a key={d.slug} href={`/docs/${d.slug}`} aria-current={d.slug === current ? "page" : undefined}>
                  {d.title.length > 44 ? `${d.title.slice(0, 42)}…` : d.title}
                </a>
              ))
            )}
          </div>
        );
      })}
    </nav>
  );
}

function ApiReference() {
  const ops = apiOperations();
  const tags = [...new Set(ops.map((o) => o.tag || "other"))];
  return (
    <div className="md">
      <h1>API reference</h1>
      <p>
        Generated from <code>docs/openapi.yaml</code>, which the API exports from its own route schemas. Every amount is an
        integer base-unit string. Every mutation needs an <code>Idempotency-Key</code> header. All routes except sign-in
        need a bearer token (a wallet session or a short-lived service-principal token); a person in several
        organizations picks one with the <code>Fedora-Org</code> header. <code>/v1</code> is served unchanged beside{" "}
        <code>/v2</code>.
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

/** P11: one document, rendered safely from the repository's Markdown. */
export default async function DocPage({ params }: { params: P }) {
  const slug = (await params).slug.join("/");
  const d = doc(slug);
  if (!d) notFound();
  const isApi = d.slug === "api";
  const source = isApi ? "" : readDoc(d);
  const toc = isApi ? [] : outline(source);
  const generated = d.slug === "capability-catalog";

  return (
    <div className="page">
      <Crumbs items={[{ href: "/docs", label: "Docs" }, { label: d.group }, { label: d.title }]} />
      <div className="docs-layout">
        <DocsNav current={d.slug} />
        <article style={{ minWidth: 0 }}>
          {generated && (
            <div style={{ marginBottom: 24 }}>
              <Notice tone="info">This page is generated from reviewed code and a registry snapshot by <code>pnpm catalog:generate</code>.</Notice>
            </div>
          )}
          {isApi ? <ApiReference /> : <Markdown source={source} resolveLink={resolverFor(d)} />}
          {toc.length > 3 && (
            <details className="disclose" style={{ marginTop: 40 }}>
              <summary>On this page ({toc.length} sections)</summary>
              <div className="disclose-body">
                <ul className="stack-sm" style={{ margin: 0, paddingLeft: 18 }}>
                  {toc.map((t) => <li key={t.id}><a href={`#${t.id}`} style={{ color: "var(--fg-secondary)" }}>{t.text}</a></li>)}
                </ul>
              </div>
            </details>
          )}
          <p className="muted small" style={{ marginTop: 40 }}>Source: <code className="mono-sm">docs/{d.file}</code></p>
        </article>
      </div>
    </div>
  );
}
