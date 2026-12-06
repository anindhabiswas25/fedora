/**
 * The reference private computation a gateway runs locally: group-by and exact sums over a CSV, with
 * groups smaller than the threshold suppressed. Pure: no I/O, no key. The gateway (apps/gateway) reads the
 * data, calls this, keeps the raw evidence and signs the redacted report.
 */
import { sha256Label } from "@fedora/domain";
import type { GatewayInput, GatewayReport } from "./gateway-report.ts";

const SCALE = 6;

function parseCsv(text: string): Record<string, string>[] {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((l) => l.length > 0);
  const [head, ...rows] = lines;
  if (!head) return [];
  const cols = head.split(",").map((c) => c.trim());
  return rows.map((r) => {
    const cells = r.split(",");
    return Object.fromEntries(cols.map((c, i) => [c, (cells[i] ?? "").trim()]));
  });
}

function toUnits(v: string): bigint {
  const m = /^(-?)(\d{1,30})(?:\.(\d{1,6}))?$/.exec(v);
  if (!m) throw new Error(`not a decimal: ${v.slice(0, 20)}`);
  const frac = (m[3] ?? "").padEnd(SCALE, "0");
  const n = BigInt(`${m[2]}${frac}`);
  return m[1] === "-" ? -n : n;
}

function fromUnits(n: bigint): string {
  const neg = n < 0n;
  const a = neg ? -n : n;
  const s = a.toString().padStart(SCALE + 1, "0");
  const int = s.slice(0, -SCALE);
  const frac = s.slice(-SCALE).replace(/0+$/, "");
  return `${neg ? "-" : ""}${int}${frac ? `.${frac}` : ""}`;
}

export function aggregate(csv: string, input: Pick<GatewayInput, "params" | "minGroupSize">) {
  const rows = parseCsv(csv);
  const groups = new Map<string, { count: number; sums: Map<string, bigint> }>();
  for (const r of rows) {
    const key = r[input.params.groupBy] ?? "";
    const g = groups.get(key) ?? { count: 0, sums: new Map(input.params.sum.map((c) => [c, 0n])) };
    g.count++;
    for (const c of input.params.sum) {
      const v = r[c] ?? "";
      if (v !== "") g.sums.set(c, (g.sums.get(c) ?? 0n) + toUnits(v));
    }
    groups.set(key, g);
  }
  const kept = [...groups.entries()]
    .filter(([, g]) => g.count >= input.minGroupSize)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, g]) => ({
      key,
      count: g.count,
      sums: Object.fromEntries([...g.sums.entries()].map(([c, v]) => [c, fromUnits(v)])),
    }));
  return { rows: rows.length, groups: kept, suppressedGroups: groups.size - kept.length };
}

/** The redacted report for a job, before signing. */
export function buildReport(o: {
  jobId: string;
  termsHash: string;
  input: GatewayInput;
  csv: string;
  gatewayVersion: string;
}): GatewayReport {
  return {
    type: "fedora.gateway-report",
    schemaVersion: "1.0",
    jobId: o.jobId.toLowerCase(),
    termsHash: o.termsHash.toLowerCase(),
    gateway: o.input.gateway.toLowerCase(),
    policyHash: o.input.policyHash,
    connector: o.input.connector,
    operation: "aggregate",
    datasetRef: o.input.datasetRef,
    gatewayVersion: o.gatewayVersion,
    result: aggregate(o.csv, o.input),
    rawEvidenceSha256: sha256Label(new TextEncoder().encode(o.csv)),
    rawRetainedLocally: true,
  };
}

/** A synthetic private dataset (invented people and amounts) used by tests and demos. */
export const SYNTHETIC_PAYROLL = [
  "employee,department,salary,bonus",
  "Canary-Ana Example,eng,8100.50,500",
  "Canary-Ben Example,eng,7900,250.25",
  "Canary-Cleo Example,eng,8800,0",
  "Canary-Dev Example,ops,6100,100",
  "Canary-Eli Example,ops,5900.75,",
  "Canary-Fay Example,ops,6300,300",
  "Canary-Gus Example,legal,9900,1000",
  "",
].join("\n");
