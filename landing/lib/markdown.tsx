import type { ReactNode } from "react";

/**
 * A deliberately small Markdown renderer for the repository's own docs. It emits React elements only (no
 * innerHTML), so a document can never inject markup or script; raw HTML in a source file renders as text.
 * Supported: headings, paragraphs, fenced code, lists, tables, blockquotes, rules, inline code, links,
 * bold and italics. `resolveLink` maps a link target to a safe href, or null to render it as plain text.
 */
export type LinkResolver = (href: string) => string | null;

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_[\]()]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

function inline(text: string, resolve: LinkResolver, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  let n = 0;
  const re = /(`[^`]+`)|(\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\))|(\*\*([^*]+)\*\*)|(\*([^*\s][^*]*)\*)|(_([^_\s][^_]*)_)/;
  while (rest.length) {
    const m = re.exec(rest);
    if (!m) {
      out.push(rest);
      break;
    }
    if (m.index > 0) out.push(rest.slice(0, m.index));
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k}>{m[1].slice(1, -1)}</code>);
    else if (m[2]) {
      const href = resolve(m[4] ?? "");
      const label = inline(m[3] ?? "", resolve, k);
      if (href) {
        const external = /^https?:\/\//.test(href);
        out.push(
          <a key={k} href={href} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
            {label}
          </a>,
        );
      } else out.push(<span key={k}>{label}</span>);
    } else if (m[5]) out.push(<strong key={k}>{inline(m[6] ?? "", resolve, k)}</strong>);
    else if (m[7]) out.push(<em key={k}>{inline(m[8] ?? "", resolve, k)}</em>);
    else if (m[9]) out.push(<em key={k}>{inline(m[10] ?? "", resolve, k)}</em>);
    rest = rest.slice(m.index + m[0].length);
  }
  return out;
}

const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l: string) =>
  l
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));
const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

export function Markdown({ source, resolveLink }: { source: string; resolveLink: LinkResolver }) {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let b = 0;
  const used = new Map<string, number>();
  const headingId = (t: string) => {
    const base = slugify(t) || "section";
    const c = used.get(base) ?? 0;
    used.set(base, c + 1);
    return c ? `${base}-${c}` : base;
  };

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const key = `b${b++}`;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*(```|~~~)(.*)$/.exec(line);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith(fence[1] ?? "```")) code.push(lines[i++] ?? "");
      i++;
      blocks.push(
        <pre key={key} className="codeblock">
          <code>{code.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (h) {
      const level = Math.min((h[1] ?? "#").length, 4);
      const text = h[2] ?? "";
      const id = headingId(text);
      const content = inline(text, resolveLink, key);
      blocks.push(
        level === 1 ? <h1 key={key} id={id}>{content}</h1>
        : level === 2 ? <h2 key={key} id={id}>{content}</h2>
        : level === 3 ? <h3 key={key} id={id}>{content}</h3>
        : <h4 key={key} id={id}>{content}</h4>,
      );
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push(<hr key={key} />);
      i++;
      continue;
    }
    if (line.includes("|") && isTableSep(lines[i + 1] ?? "")) {
      const head = cells(line);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim()) body.push(cells(lines[i++] ?? ""));
      blocks.push(
        <table key={key}>
          <thead>
            <tr>{head.map((c, j) => <th key={`${key}h${j}`} scope="col">{inline(c, resolveLink, `${key}h${j}`)}</th>)}</tr>
          </thead>
          <tbody>
            {body.map((r, ri) => (
              <tr key={`${key}r${ri}`}>{r.map((c, j) => <td key={`${key}r${ri}c${j}`}>{inline(c, resolveLink, `${key}r${ri}c${j}`)}</td>)}</tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] ?? "")) q.push((lines[i++] ?? "").replace(/^\s*>\s?/, ""));
      blocks.push(<blockquote key={key}><p>{inline(q.join(" "), resolveLink, key)}</p></blockquote>);
      continue;
    }
    const li = listItem.exec(line);
    if (li) {
      const ordered = /\d/.test(li[2] ?? "");
      const items: { indent: number; text: string }[] = [];
      while (i < lines.length) {
        const l = lines[i] ?? "";
        const m = listItem.exec(l);
        if (m) {
          items.push({ indent: (m[1] ?? "").length, text: m[3] ?? "" });
          i++;
        } else if (l.trim() && /^\s{2,}/.test(l) && items.length) {
          const last = items[items.length - 1];
          if (last) last.text += ` ${l.trim()}`;
          i++;
        } else break;
      }
      const base = items[0]?.indent ?? 0;
      const children = items.map((it, j) => (
        <li key={`${key}l${j}`} style={it.indent > base ? { marginLeft: 20, listStyle: "circle" } : undefined}>
          {inline(it.text, resolveLink, `${key}l${j}`)}
        </li>
      ));
      blocks.push(ordered ? <ol key={key}>{children}</ol> : <ul key={key}>{children}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i] ?? "";
      if (!l.trim() || /^(#{1,6}\s|\s*(```|~~~)|\s*>)/.test(l) || listItem.test(l) || (l.includes("|") && isTableSep(lines[i + 1] ?? ""))) break;
      para.push(l.trim());
      i++;
    }
    if (para.length === 0) {
      // A line no block rule accepted and no paragraph can start with: show it verbatim rather than loop.
      para.push(line.trim());
      i++;
    }
    blocks.push(<p key={key}>{inline(para.join(" "), resolveLink, key)}</p>);
  }
  return <div className="md">{blocks}</div>;
}

/** Headings (level 2) for an on-page contents list. */
export function outline(source: string): { id: string; text: string }[] {
  const used = new Map<string, number>();
  const out: { id: string; text: string }[] = [];
  let inFence = false;
  for (const line of source.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (!h) continue;
    const text = h[2] ?? "";
    const base = slugify(text) || "section";
    const c = used.get(base) ?? 0;
    used.set(base, c + 1);
    if ((h[1] ?? "").length === 2) out.push({ id: c ? `${base}-${c}` : base, text: text.replace(/[`*_]/g, "") });
  }
  return out;
}
