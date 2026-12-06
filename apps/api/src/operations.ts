/**
 * Pure rules for scheduled procurement and workflows (plan Step 11; PRD v2 §18.1, §18.2). No I/O here:
 * the API module applies them, and unit tests pin S-01 and W-01 without a database.
 */
import { canonicalize, sha256Label } from "@fedora/domain";

// ------------------------------------------------------------------ schedules

export type Cadence =
  | { kind: "interval"; everySeconds: number }
  | { kind: "daily"; at: string; timeZone: string };

export type MissedRunPolicy = "run-all" | "latest-only";

/** Wall-clock parts of instant `t` (ms) in `timeZone`, as if they were UTC (ms). */
function localAsUtc(t: number, timeZone: string): number {
  const p: Record<string, string> = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(new Date(t))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
}

/**
 * The instant (Unix seconds) of local date `y-m-d` at `hh:mm` in `timeZone`. A local time that does not
 * exist (the spring-forward gap) moves forward by the gap; a local time that occurs twice (fall back)
 * resolves to its first occurrence.
 */
export function zonedInstant(
  y: number,
  m: number,
  d: number,
  hh: number,
  mm: number,
  timeZone: string,
): number {
  const wanted = Date.UTC(y, m - 1, d, hh, mm);
  const offsets = [wanted - 12 * 3_600_000, wanted + 12 * 3_600_000].map(
    (t) => localAsUtc(t, timeZone) - t,
  );
  const candidates = [...new Set(offsets)].map((o) => wanted - o);
  const valid = candidates.filter((t) => localAsUtc(t, timeZone) === wanted);
  const t = valid.length > 0 ? Math.min(...valid) : wanted - Math.min(...offsets);
  return Math.floor(t / 1000);
}

export function cadenceIssues(c: Cadence): string[] {
  if (c.kind === "interval")
    return Number.isInteger(c.everySeconds) && c.everySeconds >= 60 && c.everySeconds <= 31_536_000
      ? []
      : ["everySeconds must be an integer from 60 to 31536000"];
  const issues: string[] = [];
  if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(c.at)) issues.push("at must be HH:MM");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: c.timeZone });
  } catch {
    issues.push("unknown timeZone");
  }
  return issues;
}

/** Planned slots s with from < s ≤ to and s ≥ startAt (and ≤ endAt), oldest first, at most `limit`. */
export function slotsBetween(
  c: Cadence,
  startAt: number,
  endAt: number | null,
  from: number,
  to: number,
  limit = 100,
): number[] {
  const hi = endAt === null ? to : Math.min(to, endAt);
  const out: number[] = [];
  if (c.kind === "interval") {
    const k0 = Math.max(
      0,
      Math.floor((Math.max(from, startAt - 1) - startAt) / c.everySeconds) + 1,
    );
    for (let k = k0; out.length < limit; k++) {
      const s = startAt + k * c.everySeconds;
      if (s > hi) break;
      if (s > from) out.push(s);
    }
    return out;
  }
  const [hh, mm] = c.at.split(":").map(Number) as [number, number];
  // Walk local calendar days from the day before `from` (UTC date is close enough to start the walk).
  const day0 = new Date((Math.max(from, startAt) - 2 * 86_400) * 1000);
  for (let i = 0; i < 400 && out.length < limit; i++) {
    const d = new Date(Date.UTC(day0.getUTCFullYear(), day0.getUTCMonth(), day0.getUTCDate() + i));
    const s = zonedInstant(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      hh,
      mm,
      c.timeZone,
    );
    if (s > hi) break;
    if (s > from && s >= startAt && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * Which due slots run: all of them (bounded by budget and maxRuns elsewhere), or only the most recent,
 * the older ones recorded as skipped. Never silently: every due slot gets a row (S-01 accounting).
 */
export function planDue(due: number[], policy: MissedRunPolicy): { run: number[]; skip: number[] } {
  if (policy === "run-all" || due.length <= 1) return { run: due, skip: [] };
  return { run: due.slice(-1), skip: due.slice(0, -1) };
}

/** `"{{plannedAt}}"` anywhere in an intent input becomes the slot (Unix seconds). Nothing else changes. */
export function withSlot<T>(value: T, slot: number): T {
  if (value === "{{plannedAt}}") return slot as T;
  if (Array.isArray(value)) return value.map((v) => withSlot(v, slot)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withSlot(v, slot)])) as T;
  return value;
}

// ------------------------------------------------------------------ workflows

export interface WorkflowBinding {
  /** Dotted path in the step's input, e.g. "dataset.rows". */
  path: string;
  fromStep: string;
  /** A verified evidence file of the upstream step. */
  file: string;
  as: "text" | "json" | "csv-rows";
}

export interface WorkflowStep {
  id: string;
  categoryId: string;
  capability: string;
  requiredProfileId?: string;
  input: Record<string, unknown>;
  bindings?: WorkflowBinding[];
  review?: { reviewer: string; rubric: string };
  /** Ceiling for this step's quote, base units. */
  maxTotalBaseUnits: string;
  maxDurationSeconds: number;
  dependsOn: string[];
  failurePolicy: "stop" | "retry-once";
}

export interface WorkflowDefinition {
  type: "fedora.workflow";
  schemaVersion: "1.0";
  name: string;
  maxDepth: number;
  steps: WorkflowStep[];
}

export const WORKFLOW_LIMITS = { maxSteps: 10, maxDepth: 5, maxFanOut: 4 } as const;

export const workflowHashOf = (d: WorkflowDefinition) => sha256Label(canonicalize(d as never));

/**
 * W-01, structural part: unique ids, known dependencies, bindings only from dependencies, no cycle, depth
 * and fan-out within limits. Returns the steps in a valid execution order when there are no issues.
 */
export function workflowIssues(d: WorkflowDefinition): { issues: string[]; order: string[] } {
  const issues: string[] = [];
  const ids = d.steps.map((s) => s.id);
  if (d.steps.length < 1 || d.steps.length > WORKFLOW_LIMITS.maxSteps)
    issues.push(`a workflow has 1 to ${WORKFLOW_LIMITS.maxSteps} steps`);
  if (new Set(ids).size !== ids.length) issues.push("step ids must be unique");
  if (d.maxDepth < 1 || d.maxDepth > WORKFLOW_LIMITS.maxDepth)
    issues.push(`maxDepth must be 1 to ${WORKFLOW_LIMITS.maxDepth}`);
  for (const s of d.steps) {
    for (const dep of s.dependsOn)
      if (!ids.includes(dep)) issues.push(`${s.id} depends on unknown step ${dep}`);
    if (s.dependsOn.includes(s.id)) issues.push(`${s.id} depends on itself`);
    for (const b of s.bindings ?? []) {
      if (
        typeof b.path !== "string" ||
        !BINDING_PATH.test(b.path) ||
        b.path.split(".").some((k) => FORBIDDEN_KEYS.has(k))
      )
        issues.push(`${s.id}: invalid binding path`);
      if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(String(b.file)))
        issues.push(`${s.id}: invalid binding file`);
    }
    for (const b of s.bindings ?? [])
      if (!s.dependsOn.includes(b.fromStep))
        issues.push(`${s.id} binds from ${b.fromStep}, which it does not depend on`);
    if (!/^[1-9][0-9]{0,30}$/.test(s.maxTotalBaseUnits))
      issues.push(`${s.id}: maxTotalBaseUnits must be a positive integer string`);
  }
  for (const id of ids) {
    const fanOut = d.steps.filter((s) => s.dependsOn.includes(id)).length;
    if (fanOut > WORKFLOW_LIMITS.maxFanOut) issues.push(`${id} fans out to ${fanOut} steps`);
  }
  // Kahn's algorithm: anything left over is on a cycle.
  const indeg = new Map(
    d.steps.map((s) => [s.id, s.dependsOn.filter((x) => ids.includes(x)).length]),
  );
  const depth = new Map<string, number>();
  const order: string[] = [];
  const ready = d.steps.filter((s) => indeg.get(s.id) === 0).map((s) => s.id);
  for (const r of ready) depth.set(r, 1);
  while (ready.length > 0) {
    const id = ready.shift() as string;
    order.push(id);
    for (const s of d.steps.filter((x) => x.dependsOn.includes(id))) {
      depth.set(s.id, Math.max(depth.get(s.id) ?? 1, (depth.get(id) ?? 1) + 1));
      indeg.set(s.id, (indeg.get(s.id) ?? 0) - 1);
      if (indeg.get(s.id) === 0) ready.push(s.id);
    }
  }
  if (order.length !== d.steps.length && new Set(ids).size === ids.length)
    issues.push(`cycle through ${ids.filter((i) => !order.includes(i)).join(", ")}`);
  const deepest = Math.max(0, ...depth.values());
  if (deepest > d.maxDepth) issues.push(`depth ${deepest} exceeds maxDepth ${d.maxDepth}`);
  return { issues, order: issues.length === 0 ? order : [] };
}

/** W-01, budget part: the worst case (every retry used) must fit the run's budget before anything starts. */
export function workflowWorstCase(d: WorkflowDefinition): bigint {
  return d.steps.reduce(
    (sum, s) => sum + BigInt(s.maxTotalBaseUnits) * (s.failurePolicy === "retry-once" ? 2n : 1n),
    0n,
  );
}

/** Minimal RFC 4180 CSV → rows of strings keyed by the header. Empty fields stay "". */
export function csvRows(text: string): Record<string, string>[] {
  const records: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      records.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }
  const [header, ...body] = records;
  if (!header) return [];
  return body
    .filter((r) => !(r.length === 1 && r[0] === ""))
    .map((r) => Object.fromEntries(header.map((h, j) => [h, r[j] ?? ""])));
}

/** A binding path: dotted identifiers only (no empty, numeric or special segments). */
export const BINDING_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){0,7}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

/**
 * Sets `value` at a dotted path inside a copy of `input`. Only own properties are followed, and a path
 * naming __proto__, prototype or constructor is refused, so a buyer-supplied path cannot reach any
 * object's prototype.
 */
export function setPath(
  input: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const keys = path.split(".");
  if (!BINDING_PATH.test(path) || keys.some((k) => FORBIDDEN_KEYS.has(k)))
    throw new Error("invalid binding path");
  const out = structuredClone(input);
  let node: Record<string, unknown> = out;
  for (const k of keys.slice(0, -1)) {
    const next = Object.hasOwn(node, k) ? node[k] : undefined;
    if (!next || typeof next !== "object" || Array.isArray(next)) node[k] = {};
    node = node[k] as Record<string, unknown>;
  }
  node[keys[keys.length - 1] as string] = value;
  return out;
}
