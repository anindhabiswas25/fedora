/**
 * Network access for monitor-check-v1, used by the evaluator host (re-probe) and by reference providers
 * (the check). GET only, through @fedora/netguard: no redirects, capped bytes and time, public addresses
 * unless the deployment allows private fixtures.
 */
import { guardedGet } from "@fedora/netguard";
import {
  type CheckSet,
  healthOf,
  type MonitorReport,
  type Observation,
  type Outcome,
  outcomeOfStatus,
} from "./monitor.ts";
import type { MonitorEnvironment } from "./verify.ts";

export function targetProbe(baseUrl: string, allowPrivate = false): MonitorEnvironment["monitor"] {
  return {
    async get(path, timeoutMs) {
      const r = await guardedGet(new URL(path, baseUrl).toString(), {
        timeoutMs,
        maxBytes: 65_536,
        ...(allowPrivate ? { allowPrivate: true } : {}),
      });
      if (r.ok) return { outcome: outcomeOfStatus(r.status), status: r.status };
      const outcome: Outcome | null =
        r.error === "TIMEOUT"
          ? "TIMEOUT"
          : r.error === "CONNECTION_FAILED" || r.error === "DNS_RESOLUTION_FAILED"
            ? "UNREACHABLE"
            : null;
      // A policy refusal (private address, redirect, oversized answer) is not an observation of the
      // target: the evaluation abstains instead of recording a finding.
      if (outcome === null) throw new Error(`probe refused: ${r.error}`);
      return { outcome, status: null };
    },
  };
}

/** The reference check: every agreed path once, at `now` (Unix seconds). */
export async function runCheck(
  baseUrl: string,
  checkSet: CheckSet,
  now: number,
  allowPrivate = false,
): Promise<MonitorReport> {
  const probe = targetProbe(baseUrl, allowPrivate);
  const observations: Observation[] = [];
  for (const path of checkSet.paths) {
    const t0 = Date.now();
    const r = await probe.get(path, checkSet.timeoutMs);
    observations.push({ path, outcome: r.outcome, status: r.status, latencyMs: Date.now() - t0 });
  }
  return {
    type: "fedora.monitor-report",
    schemaVersion: "1.0",
    checkSetId: checkSet.id,
    checkedAt: now,
    observations,
    health: healthOf(observations),
  };
}
