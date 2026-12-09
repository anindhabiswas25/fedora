import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * The public documentation is the repository's own docs/ folder, read at build time. Only the files listed
 * here are published; anything else (key inventory, PRDs, founder notes) stays out of the site.
 */
export const DOCS_DIR = process.env.FEDORA_DOCS_DIR ?? path.join(process.cwd(), "..", "docs");

export interface DocEntry {
  slug: string;
  file: string;
  title: string;
  group: "Start" | "Trust" | "Operate" | "Release reports" | "Decisions";
  audience?: string;
}

const RELEASES = [
  "api-logout-and-lists",
  "web-app",
  "aevum-smoke-research-content",
  "aevum-smoke-monitor-documents",
  "step-16-release",
  "step-15-leases-evaluators",
  "step-14-gateway",
  "step-13-enterprise",
  "step-12-dispute-escrow",
  "step-11-operations",
  "step-10-ai-layer",
  "step-9-review",
  "step-8-software-ai",
  "step-7-deterministic",
  "step-6-data-transform",
  "step-5-generic-jobs",
  "step-4-plugin-sdk",
  "step-3-registry",
  "step-2-generic-domain",
  "F0-baseline",
];
const ADRS = [
  "001-escrow",
  "002-identity",
  "003-evidence-canonicalization",
  "004-evaluation-acceptance-thresholds",
  "005-finality-and-confirmations",
  "006-dispute-escrow",
  "009-qualification-trials",
  "010-horizontal-expansion",
  "011-sealed-inputs-and-code-sandbox",
  "012-human-review",
  "013-ai-layer",
  "014-schedules-and-workflows",
  "015-enterprise-governance",
  "016-customer-gateway",
  "017-leases-and-evaluator-network",
];

function titleOf(file: string): string {
  try {
    const first = readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ DOCS_DIR, file), "utf8").split("\n").find((l) => l.startsWith("# "));
    return (first ?? file).replace(/^#\s+/, "").replace(/`/g, "");
  } catch {
    return file;
  }
}

const ENTRIES: DocEntry[] = [
  { slug: "provider-guide", file: "provider-guide.md", group: "Start", audience: "Providers", title: "" },
  { slug: "api", file: "openapi.yaml", group: "Start", audience: "Buyers, agents and providers", title: "API reference" },
  { slug: "capability-catalog", file: "capability-catalog.md", group: "Start", title: "" },
  { slug: "trust-assumptions", file: "trust-assumptions.md", group: "Trust", title: "" },
  { slug: "threat-model", file: "threat-model.md", group: "Trust", title: "" },
  { slug: "security-matrix", file: "release-evidence/security-matrix.md", group: "Trust", title: "" },
  { slug: "aevum-deployment", file: "aevum-deployment.md", group: "Operate", title: "" },
  { slug: "runbooks", file: "runbooks.md", group: "Operate", title: "" },
  { slug: "test-report", file: "test-report.md", group: "Operate", title: "" },
  { slug: "chain-preflight-report", file: "chain-preflight-report.md", group: "Operate", title: "" },
  ...RELEASES.map((r) => ({ slug: `release-evidence/${r}`, file: `release-evidence/${r}.md`, group: "Release reports" as const, title: "" })),
  ...ADRS.map((a) => ({ slug: `adr/${a}`, file: `adr/${a}.md`, group: "Decisions" as const, title: "" })),
];
export const DOCS: DocEntry[] = ENTRIES.map((d) => ({ ...d, title: d.title || titleOf(d.file) }));

export const doc = (slug: string) => DOCS.find((d) => d.slug === slug);

export function readDoc(d: DocEntry): string {
  return readFileSync(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ DOCS_DIR, d.file), "utf8");
}

/**
 * Maps a link inside a doc to a site route. Links to published docs become /docs/…; external http(s) links
 * stay; links to code or unpublished files render as plain text (null), never as a broken link.
 */
export function resolverFor(d: DocEntry) {
  const dir = path.posix.dirname(d.file);
  return (href: string): string | null => {
    if (/^https?:\/\//.test(href)) return href;
    if (href.startsWith("#")) return href;
    const [target = "", hash] = href.split("#");
    let rel = path.posix.normalize(path.posix.join(dir, target));
    if (rel.startsWith("docs/")) rel = rel.slice(5);
    const hit = DOCS.find((x) => x.file === rel || x.file === target.replace(/^docs\//, ""));
    if (!hit) return null;
    return `/docs/${hit.slug}${hash ? `#${hash}` : ""}`;
  };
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
