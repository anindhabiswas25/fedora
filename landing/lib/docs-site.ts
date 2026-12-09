import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The public documentation site (/docs). Pages come from two places:
 *  - docs/site/*.md: pages written for readers, with a small front matter block (title, lede);
 *  - repository docs (provider guide, trust assumptions, deployment…), published as they are.
 * The sidebar order below is also the reading order (previous / next). Anything not listed here, such as
 * the PRDs, founder notes, decision records and the key inventory, stays out of the site.
 */
export const DOCS_DIR = process.env.FEDORA_DOCS_DIR ?? path.join(process.cwd(), "..", "docs");

export type PageKind = "site" | "repo" | "api" | "releases" | "release";
export interface DocPage {
  slug: string; // "" is the welcome page at /docs
  title: string;
  file?: string; // relative to docs/
  kind: PageKind;
  lede?: string;
  section: string;
}
export interface DocSection {
  id: string;
  title: string;
  pages: DocPage[];
}

const site = (slug: string, title: string, section: string): DocPage => ({ slug, title, file: `site/${slug || "welcome"}.md`, kind: "site", section });
const repo = (slug: string, title: string, file: string, lede: string, section: string): DocPage => ({ slug, title, file, kind: "repo", lede, section });

const RAW: { id: string; title: string; pages: ((section: string) => DocPage)[] }[] = [
  {
    id: "start",
    title: "Start",
    pages: [
      (s) => site("", "Welcome to Fedora", s),
      (s) => site("mission", "Our mission", s),
      (s) => site("roadmap", "Status and roadmap", s),
      (s) => site("architecture", "Architecture", s),
    ],
  },
  {
    id: "getting-started",
    title: "Getting started",
    pages: [
      (s) => site("network", "Network (testnet)", s),
      (s) => site("what-you-need", "What you need", s),
      (s) => site("connect-wallet", "Connecting a wallet", s),
      (s) => site("first-job", "Hiring your first service", s),
      (s) => repo("provider-guide", "Becoming a provider", "provider-guide.md", "Register a service, qualify it on your own worker, sign quotes, run funded jobs and get paid.", s),
      (s) => site("troubleshooting", "Troubleshooting", s),
    ],
  },
  {
    id: "concepts",
    title: "Concepts",
    pages: [
      (s) => site("service-versions", "Service versions", s),
      (s) => site("quotes", "Quotes and agreements", s),
      (s) => site("mandates", "Vaults and mandates", s),
      (s) => site("escrow", "Escrow and settlement", s),
      (s) => site("evidence", "Evidence and verdicts", s),
      (s) => site("assurance", "Assurance modes", s),
      (s) => site("human-review", "Human review", s),
      (s) => site("fees", "Fees", s),
    ],
  },
  {
    id: "protocol",
    title: "Protocol spec",
    pages: [
      (s) => site("typed-data", "Signed messages (EIP-712)", s),
      (s) => site("job-lifecycle", "Job lifecycle", s),
      (s) => site("settlement-logic", "Settlement logic", s),
    ],
  },
  {
    id: "contracts",
    title: "Contracts",
    pages: [
      (s) => site("contracts", "Contracts overview", s),
      (s) => site("fedora-vault", "FedoraVault", s),
      (s) => site("job-escrow", "JobEscrow", s),
      (s) => site("dispute-escrow", "DisputeEscrow", s),
    ],
  },
  {
    id: "api",
    title: "API reference",
    pages: [
      (s) => ({ slug: "api", title: "REST endpoints", kind: "api", file: "openapi.yaml", lede: "Every /v1 and /v2 route, generated from the API's own route schemas.", section: s }),
      (s) => site("api-flows", "Buyer and provider flows", s),
      (s) => site("mcp", "MCP adapter", s),
      (s) => site("sdks", "SDKs and CLI", s),
    ],
  },
  {
    id: "reference",
    title: "Reference",
    pages: [
      (s) => repo("aevum-deployment", "Deployments", "aevum-deployment.md", "Contract addresses, chain settings and the live runs on QDay Aevum testnet.", s),
      (s) => repo("capability-catalog", "Service categories", "capability-catalog.md", "Every category, its evaluation profile and the evidence behind its status.", s),
      (s) => repo("trust-assumptions", "Trust assumptions", "trust-assumptions.md", "What Fedora relies on without proving it, and what happens if each assumption fails.", s),
      (s) => repo("threat-model", "Threat model", "threat-model.md", "The threats we design against and the controls for each.", s),
      (s) => repo("security-matrix", "Security matrix", "release-evidence/security-matrix.md", "Cross-category threats and the named tests that cover them.", s),
      (s) => repo("runbooks", "Runbooks", "runbooks.md", "How operators respond to incidents and discrepancies.", s),
      (s) => repo("test-report", "Test report", "test-report.md", "What the test suites cover and the results of the launch run.", s),
      (s) => repo("chain-preflight-report", "Chain preflight", "chain-preflight-report.md", "Checks of QDay Aevum's behaviour before the contracts were deployed.", s),
      (s) => ({ slug: "release-evidence", title: "Release reports", kind: "releases", lede: "One report per build step: what changed, the commands run and real transaction hashes.", section: s }),
      (s) => site("faq", "FAQ", s),
    ],
  },
];

export const SECTIONS: DocSection[] = RAW.map((r) => ({ id: r.id, title: r.title, pages: r.pages.map((p) => p(r.title)) }));
export const ORDER: DocPage[] = SECTIONS.flatMap((s) => s.pages);

/** Release reports: every file in docs/release-evidence except the security matrix (listed above). */
function releaseFiles(): string[] {
  try {
    return readdirSync(path.join(DOCS_DIR, "release-evidence"))
      .filter((f) => f.endsWith(".md") && f !== "security-matrix.md")
      .map((f) => f.replace(/\.md$/, ""));
  } catch {
    return [];
  }
}

export function releasePages(): DocPage[] {
  return releaseFiles().map((name) => {
    const file = `release-evidence/${name}.md`;
    return { slug: `release-evidence/${name}`, title: h1Of(file) ?? name, file, kind: "release" as const, section: "Reference" };
  });
}

/** Reports in reading order: the newest steps first, then the others. */
export function sortedReleases(): DocPage[] {
  const step = (s: string) => Number(/step-(\d+)/.exec(s)?.[1] ?? -1);
  return releasePages().sort((a, b) => step(b.slug) - step(a.slug) || a.slug.localeCompare(b.slug));
}

export function allPages(): DocPage[] {
  return [...ORDER, ...releasePages()];
}

export function findPage(slug: string): DocPage | undefined {
  return allPages().find((p) => p.slug === slug);
}

export function read(file: string): string {
  return readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ DOCS_DIR, file), "utf8");
}

function h1Of(file: string): string | undefined {
  try {
    const line = read(file).split("\n").find((l) => l.startsWith("# "));
    return line?.replace(/^#\s+/, "").replace(/`/g, "");
  } catch {
    return undefined;
  }
}

export interface Loaded {
  title: string;
  lede?: string;
  body: string;
}

/** A page's title, lede and Markdown body (front matter and the leading H1 removed). */
export function load(p: DocPage): Loaded {
  if (!p.file || p.kind === "api") return { title: p.title, lede: p.lede, body: "" };
  let src = read(p.file).replace(/\r\n/g, "\n");
  let title = p.title;
  let lede = p.lede;
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (fm) {
    for (const line of (fm[1] ?? "").split("\n")) {
      const m = /^(\w+):\s*(.*)$/.exec(line);
      if (m?.[1] === "title") title = m[2] ?? title;
      if (m?.[1] === "lede") lede = m[2];
    }
    src = src.slice(fm[0].length);
  }
  src = src.replace(/^\s*# .*\n/, "");
  return { title, lede, body: src };
}

/** Previous and next pages in sidebar order (release reports have none). */
export function neighbours(slug: string): { prev?: DocPage; next?: DocPage } {
  const i = ORDER.findIndex((p) => p.slug === slug);
  if (i < 0) return {};
  return { prev: ORDER[i - 1], next: ORDER[i + 1] };
}

export const href = (p: DocPage) => (p.slug ? `/docs/${p.slug}` : "/docs");

/**
 * Maps a link inside a page to a site route: absolute site paths and http(s) stay; links to published repo
 * files become /docs/…; anything else (code, unpublished files) renders as plain text.
 */
export function resolverFor(p: DocPage) {
  const dir = path.posix.dirname(p.file ?? "x");
  const pages = allPages();
  return (link: string): string | null => {
    if (/^https?:\/\//.test(link) || link.startsWith("/") || link.startsWith("#")) return link;
    const [target = "", hash] = link.split("#");
    let rel = path.posix.normalize(path.posix.join(dir, target));
    if (rel.startsWith("docs/")) rel = rel.slice(5);
    const hit = pages.find((x) => x.file === rel || x.file === target.replace(/^docs\//, ""));
    if (!hit) return null;
    return `${href(hit)}${hash ? `#${hash}` : ""}`;
  };
}

/** Search over titles, ledes and text. */
export function search(q: string): DocPage[] {
  const ql = q.toLowerCase();
  return allPages().filter((p) => {
    if (p.title.toLowerCase().includes(ql) || p.lede?.toLowerCase().includes(ql)) return true;
    if (!p.file || p.kind === "api") return false;
    try {
      return read(p.file).toLowerCase().includes(ql);
    } catch {
      return false;
    }
  });
}

/** The API reference, read from docs/openapi.yaml (generated from the running API's route schemas). */
export function apiOperations(): { method: string; path: string; summary: string; tag: string; public: boolean }[] {
  const text = readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ DOCS_DIR, "openapi.yaml"), "utf8");
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l === "paths:");
  const ops: { method: string; path: string; summary: string; tag: string; public: boolean }[] = [];
  let current = "";
  let op: (typeof ops)[number] | null = null;
  let inTags = false;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i] ?? "";
    if (/^\S/.test(l)) break;
    const p = /^ {2}(\/\S*):\s*$/.exec(l);
    if (p) {
      current = p[1] ?? "";
      continue;
    }
    const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(l);
    if (m) {
      op = { method: (m[1] ?? "").toUpperCase(), path: current, summary: "", tag: "", public: false };
      ops.push(op);
      inTags = false;
      continue;
    }
    if (!op) continue;
    const s = /^ {6}summary:\s*(.*)$/.exec(l);
    if (s) op.summary = (s[1] ?? "").replace(/^["']|["']$/g, "");
    if (/^ {6}tags:\s*$/.test(l)) inTags = true;
    else if (inTags) {
      const t = /^ {8}-\s*(.*)$/.exec(l);
      if (t && !op.tag) op.tag = t[1] ?? "";
      else if (!t) inTags = false;
    }
    if (/^ {6}security:\s*\[\]\s*$/.test(l)) op.public = true;
  }
  return ops;
}
