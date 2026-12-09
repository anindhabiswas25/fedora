"use client";

import { useId, useState } from "react";
import type { JsonSchema } from "@/lib/catalog";

/**
 * A form generated from a profile's pinned JSON Schema, for every category (UX PRD §7). It renders strings,
 * numbers, booleans, enums, constants, objects, lists of values and lists of objects; any shape it does not
 * model gets a JSON sub-editor instead of a guess. Client checks are a convenience: the server validates
 * the same schema again before any quote.
 */
type Value = unknown;

export function initialValue(s: JsonSchema): Value {
  if (s.const !== undefined) return s.const;
  if (s.default !== undefined) return s.default;
  if (s.enum) return s.type === "array" ? [] : "";
  const t = Array.isArray(s.type) ? s.type[0] : s.type;
  if (t === "object") {
    if (!s.properties) return {};
    const req = new Set(s.required ?? []);
    const out: Record<string, Value> = {};
    for (const [k, v] of Object.entries(s.properties)) if (req.has(k)) out[k] = initialValue(v);
    return out;
  }
  if (t === "array") return [];
  if (t === "boolean") return false;
  if (t === "integer" || t === "number") return "";
  return "";
}

/** Converts the editing state (numbers typed as text) into the JSON the API receives. */
export function toJson(s: JsonSchema, v: Value): Value {
  const t = Array.isArray(s.type) ? s.type[0] : s.type;
  if (s.const !== undefined) return s.const;
  if ((t === "integer" || t === "number") && typeof v === "string") return v.trim() === "" ? undefined : Number(v);
  if (t === "object" && s.properties && v && typeof v === "object" && !Array.isArray(v)) {
    const out: Record<string, Value> = {};
    for (const [k, sub] of Object.entries(s.properties)) {
      const x = toJson(sub, (v as Record<string, Value>)[k]);
      if (x !== undefined && x !== "") out[k] = x;
    }
    return out;
  }
  if (t === "array" && Array.isArray(v) && s.items) return v.map((x) => toJson(s.items as JsonSchema, x));
  return v;
}

/** Field-level problems, keyed by a dotted path, for an accessible error summary. */
export function validate(s: JsonSchema, v: Value, path = ""): Record<string, string> {
  const errs: Record<string, string> = {};
  const t = Array.isArray(s.type) ? s.type[0] : s.type;
  const name = path || "value";
  if (s.const !== undefined) return errs;
  if (s.enum && t !== "array") {
    if (v === "" || v === undefined) errs[name] = "Choose a value";
    return errs;
  }
  if (t === "string" && typeof v === "string") {
    if (s.minLength && v.length < s.minLength) errs[name] = v.length === 0 ? "Required" : `At least ${s.minLength} characters`;
    else if (s.maxLength && v.length > s.maxLength) errs[name] = `At most ${s.maxLength} characters`;
    else if (s.pattern && v && !new RegExp(s.pattern).test(v)) errs[name] = "Doesn't match the expected format";
  }
  if ((t === "integer" || t === "number") && typeof v === "string") {
    if (v.trim() === "") errs[name] = "Required";
    else if (Number.isNaN(Number(v)) || (t === "integer" && !Number.isInteger(Number(v)))) errs[name] = t === "integer" ? "Enter a whole number" : "Enter a number";
    else if (s.minimum !== undefined && Number(v) < s.minimum) errs[name] = `At least ${s.minimum}`;
    else if (s.maximum !== undefined && Number(v) > s.maximum) errs[name] = `At most ${s.maximum}`;
  }
  if (t === "array" && Array.isArray(v)) {
    if (s.minItems && v.length < s.minItems) errs[name] = `Add at least ${s.minItems}`;
    else if (s.maxItems && v.length > s.maxItems) errs[name] = `At most ${s.maxItems}`;
    else if (s.items) v.forEach((x, i) => Object.assign(errs, validate(s.items as JsonSchema, x, `${name}[${i}]`)));
  }
  if (t === "object" && s.properties && v && typeof v === "object") {
    const req = new Set(s.required ?? []);
    for (const [k, sub] of Object.entries(s.properties)) {
      const x = (v as Record<string, Value>)[k];
      const p = path ? `${path}.${k}` : k;
      if (x === undefined) {
        if (req.has(k)) errs[p] = "Required";
        continue;
      }
      Object.assign(errs, validate(sub, x, p));
    }
  }
  return errs;
}

const label = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").replace(/^\w/, (c) => c.toUpperCase());

function hint(s: JsonSchema): string {
  const h: string[] = [];
  if (s.description) h.push(s.description);
  if (s.pattern) h.push(`Format: ${s.pattern}`);
  if (s.minimum !== undefined || s.maximum !== undefined) h.push(`Range ${s.minimum ?? "…"} to ${s.maximum ?? "…"}`);
  if (s.maxLength) h.push(`Up to ${s.maxLength} characters`);
  return h.join(" · ");
}

function JsonSub({ value, onChange, id, describedBy }: { value: Value; onChange: (v: Value) => void; id: string; describedBy?: string }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [bad, setBad] = useState(false);
  return (
    <>
      <textarea
        id={id}
        className="textarea code"
        value={text}
        aria-invalid={bad}
        aria-describedby={describedBy}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setBad(false);
          } catch {
            setBad(true);
          }
        }}
      />
      {bad && <span className="err">Not valid JSON yet</span>}
    </>
  );
}

function Field({ name, s, value, onChange, required, errors, path }: { name: string; s: JsonSchema; value: Value; onChange: (v: Value) => void; required: boolean; errors: Record<string, string>; path: string }) {
  const id = useId();
  const t = Array.isArray(s.type) ? s.type[0] : s.type;
  const err = errors[path];
  const help = hint(s);
  const helpId = `${id}-help`;
  const errId = `${id}-err`;
  const describedBy = [help ? helpId : "", err ? errId : ""].filter(Boolean).join(" ") || undefined;
  const head = (
    <label htmlFor={id}>
      {label(name)} {required ? <span className="muted">(required)</span> : <span className="muted">(optional)</span>}
    </label>
  );
  const foot = (
    <>
      {help && <span id={helpId} className="help">{help}</span>}
      {err && <span id={errId} className="err">{err}</span>}
    </>
  );

  if (s.const !== undefined)
    return (
      <div className="field">
        <span className="label">{label(name)}</span>
        <span className="mono-sm muted">Fixed by this profile: {JSON.stringify(s.const)}</span>
      </div>
    );

  if (t === "object" && s.properties) {
    const obj = (value && typeof value === "object" ? value : {}) as Record<string, Value>;
    const req = new Set(s.required ?? []);
    return (
      <fieldset className="fs-group">
        <legend>{label(name)}{required ? "" : " (optional)"}</legend>
        {err && <span className="err">{err}</span>}
        {Object.entries(s.properties).map(([k, sub]) => (
          <Field key={k} name={k} s={sub} path={`${path}.${k}`} value={obj[k] ?? (req.has(k) ? initialValue(sub) : undefined)} required={req.has(k)} errors={errors}
            onChange={(v) => onChange({ ...obj, [k]: v })} />
        ))}
      </fieldset>
    );
  }

  if (t === "array" && s.items?.enum) {
    const arr = Array.isArray(value) ? (value as Value[]) : [];
    return (
      <fieldset className="fs-group">
        <legend>{label(name)}{required ? " (required)" : " (optional)"}</legend>
        <div className="row" style={{ gap: 16 }}>
          {s.items.enum.map((opt) => (
            <label key={String(opt)} className="checkbox">
              <input type="checkbox" checked={arr.includes(opt)} onChange={(e) => onChange(e.target.checked ? [...arr, opt] : arr.filter((x) => x !== opt))} />
              {String(opt)}
            </label>
          ))}
        </div>
        {foot}
      </fieldset>
    );
  }

  if (t === "array" && s.items && (s.items.type === "string" || s.items.type === "integer" || s.items.type === "number")) {
    const arr = Array.isArray(value) ? (value as Value[]) : [];
    const numeric = s.items.type !== "string";
    return (
      <div className="field">
        {head}
        <textarea id={id} className="textarea" style={{ minHeight: 80 }} aria-invalid={!!err} aria-describedby={describedBy}
          value={arr.map(String).join("\n")}
          onChange={(e) => {
            const lines = e.target.value.split("\n").map((x) => x.trim()).filter(Boolean);
            onChange(numeric ? lines.map(Number) : lines);
          }} />
        <span className="help">One per line.{s.items.pattern ? ` Each must match ${s.items.pattern}.` : ""}</span>
        {foot}
      </div>
    );
  }

  if (t === "array" && s.items?.type === "object" && s.items.properties) {
    const arr = Array.isArray(value) ? (value as Value[]) : [];
    const item = s.items;
    return (
      <fieldset className="fs-group">
        <legend>{label(name)}{required ? " (required)" : " (optional)"} · {arr.length} item{arr.length === 1 ? "" : "s"}</legend>
        {arr.map((x, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional list the person edits
          <div key={i} className="stack-sm" style={{ borderTop: i ? "1px solid var(--border-default)" : undefined, paddingTop: i ? 12 : 0 }}>
            <Field name={`${label(name)} ${i + 1}`} s={item} path={`${path}[${i}]`} value={x} required errors={errors}
              onChange={(v) => onChange(arr.map((y, j) => (j === i ? v : y)))} />
            <div><button type="button" className="btn btn-sm btn-ghost" onClick={() => onChange(arr.filter((_, j) => j !== i))}>Remove item {i + 1}</button></div>
          </div>
        ))}
        <div><button type="button" className="btn btn-sm" onClick={() => onChange([...arr, initialValue(item)])} disabled={s.maxItems !== undefined && arr.length >= s.maxItems}>Add item</button></div>
        {foot}
      </fieldset>
    );
  }

  if (s.enum)
    return (
      <div className="field">
        {head}
        <select id={id} className="select" value={String(value ?? "")} aria-invalid={!!err} aria-describedby={describedBy}
          onChange={(e) => {
            const raw = e.target.value;
            const opt = s.enum?.find((o) => String(o) === raw);
            onChange(opt ?? raw);
          }}>
          <option value="">Choose…</option>
          {s.enum.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
        </select>
        {foot}
      </div>
    );

  if (t === "boolean")
    return (
      <div className="field">
        <label className="checkbox" htmlFor={id}>
          <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} aria-describedby={describedBy} />
          {label(name)}
        </label>
        {foot}
      </div>
    );

  if (t === "integer" || t === "number")
    return (
      <div className="field">
        {head}
        <input id={id} className="input" inputMode={t === "integer" ? "numeric" : "decimal"} value={String(value ?? "")} aria-invalid={!!err} aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)} />
        {foot}
      </div>
    );

  if (t === "string") {
    const long = (s.maxLength ?? 0) > 300;
    return (
      <div className="field">
        {head}
        {long ? (
          <textarea id={id} className="textarea" value={String(value ?? "")} maxLength={s.maxLength} aria-invalid={!!err} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} />
        ) : (
          <input id={id} className="input" value={String(value ?? "")} maxLength={s.maxLength} aria-invalid={!!err} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value)} />
        )}
        {foot}
      </div>
    );
  }

  // A shape this form does not model (free-form maps, unions): edit it as JSON rather than guess.
  return (
    <div className="field">
      {head}
      <JsonSub id={id} value={value} onChange={onChange} describedBy={describedBy} />
      <span className="help">Edited as JSON: this part of the schema allows several shapes.</span>
      {foot}
    </div>
  );
}

export function SchemaForm({ schema, value, onChange, errors }: { schema: JsonSchema; value: Value; onChange: (v: Value) => void; errors: Record<string, string> }) {
  const obj = (value && typeof value === "object" ? value : {}) as Record<string, Value>;
  const req = new Set(schema.required ?? []);
  return (
    <div className="stack">
      {Object.entries(schema.properties ?? {}).map(([k, sub]) => (
        <Field key={k} name={k} s={sub} path={k} value={obj[k] ?? (req.has(k) ? initialValue(sub) : undefined)} required={req.has(k)} errors={errors}
          onChange={(v) => onChange({ ...obj, [k]: v })} />
      ))}
    </div>
  );
}
