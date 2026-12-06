/**
 * monitor-check-v1 rules (part of the codeHash): how one observation is classified and how health follows
 * from the observations. A failed check of a reachable target (an outage) is a valid finding; a check that
 * was not performed is not.
 */
import { canonicalize, sha256Label } from "@fedora/domain";

export const REPORT_FILE = "report.json";
export const OUTCOMES = ["OK", "HTTP_ERROR", "UNREACHABLE", "TIMEOUT"] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type Health = "UP" | "DEGRADED" | "DOWN";

export interface CheckSet {
  id: string;
  /** GET paths on the approved target. */
  paths: string[];
  timeoutMs: number;
}

export interface MonitorInput {
  targetRef: string;
  checkSet: CheckSet;
  checkSetHash: string;
  /** The planned check time (Unix seconds), e.g. a schedule slot. */
  plannedAt: number;
  /** The check must be made within this many seconds after plannedAt. */
  windowSeconds: number;
}

export interface Observation {
  path: string;
  outcome: Outcome;
  status: number | null;
  latencyMs: number;
}

export interface MonitorReport {
  type: "fedora.monitor-report";
  schemaVersion: "1.0";
  checkSetId: string;
  checkedAt: number;
  observations: Observation[];
  health: Health;
}

export const checkSetHashOf = (c: CheckSet) => sha256Label(canonicalize(c as never));

/** 2xx is OK; any other status is an HTTP error. */
export const outcomeOfStatus = (status: number): Outcome =>
  status >= 200 && status < 300 ? "OK" : "HTTP_ERROR";

/** UP: every path OK. DOWN: no path answered. DEGRADED: anything else. */
export function healthOf(obs: readonly { outcome: Outcome }[]): Health {
  if (obs.every((o) => o.outcome === "OK")) return "UP";
  if (obs.every((o) => o.outcome === "UNREACHABLE" || o.outcome === "TIMEOUT")) return "DOWN";
  return "DEGRADED";
}

export const monitorSummaryOf = (r: MonitorReport) => ({
  observations: r.observations.length,
  health: r.health,
});
