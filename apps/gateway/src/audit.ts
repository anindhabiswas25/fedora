/**
 * The gateway's local audit log: append-only JSON lines, each carrying the sha256 of the previous line,
 * so a deleted or edited line breaks the chain. It records every job the gateway saw and what it decided.
 * It stays on the customer's side.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

export interface AuditEntry {
  at: string;
  jobId: string;
  decision: "ALLOW" | "DENY";
  reasons: string[];
  connector: string | null;
  datasetRef: string | null;
  rawEvidenceSha256?: string;
  reportSha256?: string;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const GENESIS = "0".repeat(64);

function lastHash(path: string): string {
  if (!existsSync(path)) return GENESIS;
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const last = lines.at(-1);
  return last ? sha(last) : GENESIS;
}

export function appendAudit(path: string, e: AuditEntry) {
  const line = JSON.stringify({ ...e, prev: lastHash(path) });
  appendFileSync(path, `${line}\n`, { mode: 0o600 });
}

export function readAudit(path: string): (AuditEntry & { prev: string })[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** True when every line links to the one before it. */
export function auditChainIntact(path: string): boolean {
  if (!existsSync(path)) return true;
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  let prev = GENESIS;
  for (const l of lines) {
    if ((JSON.parse(l) as { prev: string }).prev !== prev) return false;
    prev = sha(l);
  }
  return true;
}
