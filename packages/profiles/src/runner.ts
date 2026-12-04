import { canonicalize, type Sha256Label, sha256Label } from "@fedora/domain";
import { type FetchFailure, guardedGet } from "@fedora/netguard";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { Suite } from "./suite.ts";
import { suiteIssues } from "./suite.ts";

/**
 * Executes an api-replay-v1 suite and records OBSERVATIONS (PRD §18: "worker submits actual
 * observations, not merely pass flags"). The same runner is used by the reference provider and, as an
 * independent second execution, by the evaluator.
 */
export type Outcome = "PASS" | "FAIL" | "ERROR";

export interface Observation {
  testId: string;
  method: "GET";
  path: string;
  /** HTTP status, or null when no response arrived. */
  status: number | null;
  /** Transport-level failure, or null. */
  error: FetchFailure | null;
  /** SHA-256 of the exact response body bytes, or null when no body arrived. */
  bodySha256: Sha256Label | null;
  /** Schema result when the test has a schema and the status matched; otherwise null. */
  schemaValid: boolean | null;
  outcome: Outcome;
  /** Claimed by whoever ran it; excluded from replay comparison. */
  durationMs: number;
}

export const MAX_BODY_BYTES = 64 * 1024;

const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv2020) => Ajv2020;
const ajv = addFormats(new Ajv2020({ strict: false, allErrors: false }));
const compiled = new Map<string, ReturnType<typeof ajv.compile>>();

function schemaCheck(schema: Record<string, unknown>, body: Buffer): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return false;
  }
  const key = canonicalize(schema);
  let fn = compiled.get(key);
  if (!fn) {
    fn = ajv.compile(schema);
    compiled.set(key, fn);
  }
  return Boolean(fn(parsed));
}

export class SuiteRefused extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`suite refused: ${issues.join(", ")}`);
    this.name = "SuiteRefused";
    this.issues = issues;
  }
}

export interface RunOptions {
  /** Approved target base URL (origin, optionally with a path prefix). */
  baseUrl: string;
  /** Fixture or customer-hosted targets only (PRD §16): permits loopback/private and plain HTTP. */
  allowPrivate?: boolean;
  /** Tag requests so a fixture can attribute traffic. */
  attemptId?: string;
}

/** Runs every test sequentially. Throws SuiteRefused (and sends nothing) if the suite is out of scope. */
export async function runSuite(suite: Suite, opts: RunOptions): Promise<Observation[]> {
  const issues = suiteIssues(suite);
  if (issues.length > 0) throw new SuiteRefused(issues);
  const base = new URL(opts.baseUrl);
  const observations: Observation[] = [];
  for (const t of suite.tests) {
    const url = new URL(base.pathname.replace(/\/$/, "") + t.path, base.origin);
    if (url.origin !== base.origin) throw new SuiteRefused(["PATH_OUT_OF_SCOPE"]);
    const started = performance.now();
    const res = await guardedGet(url.toString(), {
      timeoutMs: t.timeoutMs,
      maxBytes: MAX_BODY_BYTES,
      ...(opts.allowPrivate ? { allowPrivate: true } : {}),
      ...(opts.attemptId ? { headers: { "x-fedora-attempt": opts.attemptId } } : {}),
    });
    const durationMs = Math.round(performance.now() - started);
    if (!res.ok) {
      observations.push({
        testId: t.testId,
        method: "GET",
        path: t.path,
        status: null,
        error: res.error,
        bodySha256: null,
        schemaValid: null,
        outcome: "ERROR",
        durationMs,
      });
      continue;
    }
    const statusOk = res.status === t.expectStatus;
    const schemaValid = statusOk && t.schema ? schemaCheck(t.schema, res.body) : null;
    observations.push({
      testId: t.testId,
      method: "GET",
      path: t.path,
      status: res.status,
      error: null,
      bodySha256: sha256Label(res.body),
      schemaValid,
      outcome: statusOk && schemaValid !== false ? "PASS" : "FAIL",
      durationMs,
    });
  }
  return observations;
}

/** The fields replay compares. Timing is claimed, not compared. */
export function normalizeObservation(o: Observation): string {
  return canonicalize({
    testId: o.testId,
    outcome: o.outcome,
    status: o.status,
    error: o.error,
    bodySha256: o.bodySha256,
    schemaValid: o.schemaValid,
  });
}

export type SubjectOutcome = "NO_DEFECT_FOUND" | "DEFECT_FOUND";

/** Any failed or errored test is a finding about the application under test, not about the delivery. */
export function subjectOutcome(observations: readonly Observation[]): SubjectOutcome {
  return observations.some((o) => o.outcome !== "PASS") ? "DEFECT_FOUND" : "NO_DEFECT_FOUND";
}
