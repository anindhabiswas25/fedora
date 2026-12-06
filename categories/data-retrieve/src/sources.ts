/**
 * Source access for data-provenance-v1: the source protocol, an in-memory source for gold cases, a network
 * adapter for the evaluator (netguard: public HTTPS only unless the deployment allows private fixtures),
 * and a synthetic source server for tests and demos. Not part of the profile's codeHash: the host owns
 * how sources are reached; the verifier only compares what comes back.
 *
 * Source protocol v1 (JSON):
 *   GET {baseUrl}/records/{recordType}          → { records: SourceRecord[] }  (sorted by id)
 *   GET {baseUrl}/records/{recordType}/{id}     → SourceRecord | 404
 */
import { createServer, type Server } from "node:http";
import { guardedGet } from "@fedora/netguard";
import type { SourceRecord } from "./provenance.ts";
import type { SourceAccess } from "./verify.ts";

const enc = encodeURIComponent;

/** Synthetic product prices (invented), relative to a reference time `t`. */
export function syntheticPrices(t: number): SourceRecord[] {
  return [
    {
      id: "p-001",
      updatedAt: t - 3_600,
      fields: { sku: "LAMP-01", region: "eu", price: "19.99", currency: "EUR" },
    },
    {
      id: "p-002",
      updatedAt: t - 7_200,
      fields: { sku: "DESK-02", region: "eu", price: "149.00", currency: "EUR" },
    },
    {
      id: "p-003",
      updatedAt: t - 600,
      fields: { sku: "CHAIR-03", region: "us", price: "89.50", currency: "USD" },
    },
    {
      id: "p-004",
      updatedAt: t - 400_000,
      fields: { sku: "SHELF-04", region: "eu", price: "45.00", currency: "EUR" },
    },
    {
      id: "p-005",
      updatedAt: t - 120,
      fields: { sku: "CABLE-05", region: "eu", price: "4.50", currency: "EUR" },
    },
  ];
}

/** An in-memory source set: baseUrl → recordType → records. */
export function inMemorySources(
  sources: Record<string, Record<string, SourceRecord[]>>,
  unreachable: string[] = [],
): SourceAccess {
  return {
    async fetchRecord(baseUrl, recordType, recordId) {
      if (unreachable.includes(baseUrl)) return "UNREACHABLE";
      const r = sources[baseUrl]?.[recordType]?.find((x) => x.id === recordId);
      return r ? structuredClone(r) : "NOT_FOUND";
    },
  };
}

/** The evaluator's network adapter. */
export function networkSources(opts: { allowPrivate?: boolean } = {}): SourceAccess {
  return {
    async fetchRecord(baseUrl, recordType, recordId) {
      const url = `${baseUrl.replace(/\/$/, "")}/records/${enc(recordType)}/${enc(recordId)}`;
      const r = await guardedGet(url, {
        timeoutMs: 5_000,
        maxBytes: 65_536,
        allowPrivate: opts.allowPrivate ?? false,
      });
      if (!r.ok) return "UNREACHABLE";
      if (r.status === 404) return "NOT_FOUND";
      if (r.status !== 200) return "UNREACHABLE";
      try {
        const v = JSON.parse(r.body.toString("utf8")) as SourceRecord;
        if (
          typeof v.id !== "string" ||
          typeof v.updatedAt !== "number" ||
          typeof v.fields !== "object"
        )
          return "UNREACHABLE";
        return { id: v.id, updatedAt: v.updatedAt, fields: v.fields };
      } catch {
        return "UNREACHABLE";
      }
    },
  };
}

/** A synthetic source over HTTP on 127.0.0.1 (tests and demos only). */
export async function startSyntheticSource(records: Record<string, SourceRecord[]>): Promise<{
  url: string;
  records: Record<string, SourceRecord[]>;
  close(): Promise<void>;
}> {
  const server: Server = createServer((req, res) => {
    const m = /^\/records\/([^/?]+)(?:\/([^/?]+))?$/.exec(req.url ?? "");
    const list = m ? records[decodeURIComponent(m[1] as string)] : undefined;
    res.setHeader("content-type", "application/json");
    if (req.method !== "GET" || !m || !list) {
      res.statusCode = 404;
      return res.end("{}");
    }
    if (!m[2])
      return res.end(JSON.stringify({ records: [...list].sort((a, b) => (a.id < b.id ? -1 : 1)) }));
    const r = list.find((x) => x.id === decodeURIComponent(m[2] as string));
    if (!r) {
      res.statusCode = 404;
      return res.end("{}");
    }
    res.end(JSON.stringify(r));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    records,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
