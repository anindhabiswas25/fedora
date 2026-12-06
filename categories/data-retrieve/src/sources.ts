/**
 * Sources for data-provenance-v1: the source protocol, record signing (what a source does) and a synthetic
 * signed source over HTTP for tests and demos. Not part of the profile's codeHash.
 *
 * Source protocol v1 (JSON). A source has a stable `sourceId` and a signing key; it signs each record's
 * recordHash = sha256(JCS({sourceId, id, updatedAt, fields})) with EIP-191 and serves:
 *   GET {baseUrl}/records/{recordType}        → { sourceId, records: SourceRecord[] }  (sorted by id)
 *   GET {baseUrl}/records/{recordType}/{id}   → SourceRecord | 404
 */
import { createServer, type Server } from "node:http";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { recordHashOf, type SourceRecord } from "./provenance.ts";

export type UnsignedRecord = Omit<SourceRecord, "signature">;

/** Synthetic product prices (invented), relative to a reference time `t`. */
export function syntheticPrices(t: number): UnsignedRecord[] {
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

/** What a source does: sign each record's recordHash with its key. */
export async function signRecords(
  sourceId: string,
  key: Hex,
  records: UnsignedRecord[],
): Promise<SourceRecord[]> {
  const account = privateKeyToAccount(key);
  return Promise.all(
    records.map(async (r) => ({
      ...r,
      signature: await account.signMessage({ message: recordHashOf(sourceId, r) }),
    })),
  );
}

/** A synthetic signed source over HTTP (tests and demos only; 127.0.0.1 unless `listen` says otherwise). */
export async function startSyntheticSource(
  sourceId: string,
  key: Hex,
  records: Record<string, UnsignedRecord[]>,
  listen: { host?: string; port?: number } = {},
): Promise<{
  url: string;
  sourceId: string;
  address: string;
  records: Record<string, SourceRecord[]>;
  close(): Promise<void>;
}> {
  const signed: Record<string, SourceRecord[]> = {};
  for (const [type, list] of Object.entries(records))
    signed[type] = (await signRecords(sourceId, key, list)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const server: Server = createServer((req, res) => {
    const m = /^\/records\/([^/?]+)(?:\/([^/?]+))?$/.exec(req.url ?? "");
    const list = m ? signed[decodeURIComponent(m[1] as string)] : undefined;
    res.setHeader("content-type", "application/json");
    if (req.method !== "GET" || !m || !list) {
      res.statusCode = 404;
      return res.end("{}");
    }
    if (!m[2]) return res.end(JSON.stringify({ sourceId, records: list }));
    const r = list.find((x) => x.id === decodeURIComponent(m[2] as string));
    if (!r) {
      res.statusCode = 404;
      return res.end("{}");
    }
    res.end(JSON.stringify(r));
  });
  const host = listen.host ?? "127.0.0.1";
  await new Promise<void>((r) => server.listen(listen.port ?? 0, host, r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`,
    sourceId,
    address: privateKeyToAccount(key).address,
    records: signed,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
