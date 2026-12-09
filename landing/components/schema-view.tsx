import type { JsonSchema } from "@/lib/catalog";

function typeOf(s: JsonSchema): string {
  if (s.const !== undefined) return `exactly ${JSON.stringify(s.const)}`;
  if (s.enum) return `one of ${s.enum.map((e) => JSON.stringify(e)).join(", ")}`;
  if (s.type === "array") return `list of ${s.items ? typeOf(s.items) : "values"}`;
  if (Array.isArray(s.type)) return s.type.join(" or ");
  return s.type ?? (s.oneOf || s.anyOf ? "one of several shapes" : "value");
}

function limits(s: JsonSchema): string[] {
  const out: string[] = [];
  if (s.minLength !== undefined || s.maxLength !== undefined) out.push(`${s.minLength ?? 0}–${s.maxLength ?? "∞"} characters`);
  if (s.minimum !== undefined || s.maximum !== undefined) out.push(`${s.minimum ?? "−∞"}…${s.maximum ?? "∞"}`);
  if (s.minItems !== undefined || s.maxItems !== undefined) out.push(`${s.minItems ?? 0}–${s.maxItems ?? "∞"} items`);
  if (s.pattern) out.push(`pattern ${s.pattern}`);
  if (s.format) out.push(s.format);
  return out;
}

/** Read-only view of a profile's input schema: the fields a buyer supplies, from the pinned schema itself. */
export function SchemaView({ schema, depth = 0 }: { schema: JsonSchema; depth?: number }) {
  const props = Object.entries(schema.properties ?? {});
  if (props.length === 0) return <p className="muted small">No fields.</p>;
  const req = new Set(schema.required ?? []);
  return (
    <ul className="stack-sm" style={{ listStyle: "none", margin: 0, padding: depth ? "6px 0 0 16px" : 0, borderLeft: depth ? "1px solid var(--border-default)" : undefined }}>
      {props.map(([name, s]) => {
        const nested = s.type === "object" ? s : s.type === "array" && s.items?.type === "object" ? s.items : null;
        return (
          <li key={name} style={{ fontSize: 13.5 }}>
            <span className="mono-sm" style={{ color: "var(--fg-default)" }}>{name}</span>{" "}
            <span className="muted">
              {nested ? (s.type === "array" ? "list of objects" : "object") : typeOf(s)}
              {req.has(name) ? " · required" : " · optional"}
              {limits(s).length ? ` · ${limits(s).join(", ")}` : ""}
            </span>
            {s.description && <div className="muted small">{s.description}</div>}
            {nested && depth < 3 && <SchemaView schema={nested} depth={depth + 1} />}
          </li>
        );
      })}
    </ul>
  );
}
