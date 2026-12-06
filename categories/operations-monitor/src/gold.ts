/**
 * monitor-check-v1 gold set, against a fake target with fixed outcomes. An outage the evaluator also sees
 * is accepted as a finding; a check not performed (missing path, outside the window) is rejected; a
 * report the re-probe contradicts abstains.
 */
import { canonicalize, type Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { MONITOR_CHECK_V1 } from "./descriptor.ts";
import { buildMonitorEvidence } from "./evidence.ts";
import {
  type CheckSet,
  checkSetHashOf,
  healthOf,
  type MonitorInput,
  type MonitorReport,
  monitorSummaryOf,
  type Outcome,
  REPORT_FILE,
} from "./monitor.ts";
import type { MonitorEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.monitor-check-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const PLANNED = NOW - 120;

export const HEALTH_CHECKS: CheckSet = {
  id: "api-health",
  paths: ["/api/health", "/api/items", "/api/orders"],
  timeoutMs: 2000,
};
const INPUT: MonitorInput = {
  targetRef: "tgt_01J0000000000000000000000T",
  checkSet: HEALTH_CHECKS,
  checkSetHash: checkSetHashOf(HEALTH_CHECKS),
  plannedAt: PLANNED,
  windowSeconds: 300,
};

type Site = Record<string, { outcome: Outcome; status: number | null }>;
const DEGRADED_SITE: Site = {
  "/api/health": { outcome: "OK", status: 200 },
  "/api/items": { outcome: "OK", status: 200 },
  "/api/orders": { outcome: "HTTP_ERROR", status: 500 },
};
const DOWN_SITE: Site = Object.fromEntries(
  HEALTH_CHECKS.paths.map((p) => [p, { outcome: "UNREACHABLE" as const, status: null }]),
);
const fakeTarget = (site: Site): MonitorEnvironment => ({
  monitor: { get: async (path) => site[path] ?? { outcome: "HTTP_ERROR", status: 404 } },
});

function agreementFor(caseId: string): AgreementV2 {
  return {
    type: "fedora.agreement",
    schemaVersion: "2.0",
    termsVersion: "fedora-v2-terms-1",
    settlementMode: "fixed-job-v1",
    chainId: 31337,
    token: addr("token"),
    vault: addr("vault"),
    mandateId: fixed("mandate"),
    jobId: fixed(`job.${caseId}`),
    quoteId: `quote_gold${caseId.replaceAll("-", "")}`,
    provider: addr("provider"),
    evaluator: addr("evaluator"),
    platform: addr("platform"),
    serviceVersionHash: fixed("service-version"),
    categoryId: "operations.monitor",
    capability: "monitor.endpoint-check",
    profile: profileRefOf(MONITOR_CHECK_V1),
    input: INPUT as unknown as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: MONITOR_CHECK_V1.schemas.output,
    requiredArtifacts: [...MONITOR_CHECK_V1.requiredArtifacts],
    scope: { allowedOperations: ["monitor_check"], production: false },
    riskTier: "low",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "100000", evaluator: "50000", platform: "50000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
  };
}

const reportOf = (site: Site, checkedAt = PLANNED + 30): MonitorReport => {
  const observations = HEALTH_CHECKS.paths.map((path) => ({
    path,
    ...(site[path] as { outcome: Outcome; status: number | null }),
    latencyMs: 12,
  }));
  return {
    type: "fedora.monitor-report",
    schemaVersion: "1.0",
    checkSetId: HEALTH_CHECKS.id,
    checkedAt,
    observations,
    health: healthOf(observations),
  };
};

async function request(
  caseId: string,
  o: { report?: MonitorReport; bytes?: Uint8Array; site?: Site; summary?: object } = {},
): Promise<EvaluationRequest<MonitorEnvironment>> {
  const agreement = agreementFor(caseId);
  const site = o.site ?? DEGRADED_SITE;
  const report = o.report ?? reportOf(site);
  const files = {
    [REPORT_FILE]: o.bytes ?? new TextEncoder().encode(canonicalize(report as never)),
  };
  const e = buildMonitorEvidence({
    agreement,
    files,
    summary: (o.summary as Record<string, unknown>) ?? monitorSummaryOf(report),
    attemptId: `attempt_gold${caseId.replaceAll("-", "")}`,
    commitmentSalt: fixed(`evidence.${caseId}`) as Hex32,
  });
  return {
    agreement,
    onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(agreement) },
    manifest: e.manifest,
    files,
    environment: fakeTarget(site),
    now: NOW,
  };
}

const gold = (
  id: string,
  description: string,
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE",
  reasonCode: string,
  build: () => Promise<EvaluationRequest<MonitorEnvironment>>,
): GoldCase<MonitorEnvironment> => ({ id, description, expect: { decision, reasonCode }, build });

export function monitorGoldCases(): GoldCase<MonitorEnvironment>[] {
  const up: Site = { ...DEGRADED_SITE, "/api/orders": { outcome: "OK", status: 200 } };
  return [
    gold("all-up", "every check OK and confirmed", "ACCEPT", "DELIVERED", () =>
      request("all-up", { site: up }),
    ),
    gold(
      "partial-outage",
      "a 500 on /api/orders, confirmed: a valid finding",
      "ACCEPT",
      "DELIVERED",
      () => request("partial-outage"),
    ),
    gold(
      "full-outage",
      "the target unreachable, confirmed: a valid finding",
      "ACCEPT",
      "DELIVERED",
      () => request("full-outage", { site: DOWN_SITE }),
    ),
    gold("path-skipped", "one agreed path never checked", "REJECT", "CHECK_NOT_PERFORMED", () =>
      request("path-skipped", {
        report: (() => {
          const r = reportOf(DEGRADED_SITE);
          const observations = r.observations.slice(0, 2);
          return { ...r, observations, health: healthOf(observations) };
        })(),
      }),
    ),
    gold(
      "extra-path",
      "a path outside the approved check set",
      "REJECT",
      "CHECK_NOT_PERFORMED",
      () =>
        request("extra-path", {
          report: (() => {
            const r = reportOf(DEGRADED_SITE);
            return {
              ...r,
              observations: [
                ...r.observations,
                { path: "/admin/reset", outcome: "OK" as const, status: 200, latencyMs: 3 },
              ],
            };
          })(),
        }),
    ),
    gold("checked-early", "checked before the planned time", "REJECT", "CHECK_NOT_PERFORMED", () =>
      request("checked-early", { report: reportOf(DEGRADED_SITE, PLANNED - 600) }),
    ),
    gold("checked-late", "checked after the window", "REJECT", "CHECK_NOT_PERFORMED", () =>
      request("checked-late", { report: reportOf(DEGRADED_SITE, PLANNED + 301) }),
    ),
    gold(
      "health-overstated",
      "UP claimed over a failing check",
      "REJECT",
      "INCONSISTENT_REPORT",
      () => request("health-overstated", { report: { ...reportOf(DEGRADED_SITE), health: "UP" } }),
    ),
    gold("status-outcome-clash", "OK with status 500", "REJECT", "INCONSISTENT_REPORT", () =>
      request("status-outcome-clash", {
        report: (() => {
          const r = reportOf(up);
          r.observations[0] = { ...(r.observations[0] as (typeof r.observations)[0]), status: 500 };
          return r;
        })(),
        site: up,
      }),
    ),
    gold("malformed", "report.json is not a report", "REJECT", "MALFORMED_OUTPUT", () =>
      request("malformed", {
        bytes: new TextEncoder().encode('{"up":true}'),
        summary: { observations: 0, health: "UP" },
      }),
    ),
    gold("summary-lie", "the manifest summary claims UP", "REJECT", "SUMMARY_MISMATCH", () =>
      request("summary-lie", { summary: { observations: 3, health: "UP" } }),
    ),
    gold(
      "fabricated-up",
      "all UP reported while the evaluator sees the 500: abstain",
      "INCONCLUSIVE",
      "OBSERVATION_DIFFERS",
      () => request("fabricated-up", { report: reportOf(up), site: DEGRADED_SITE }),
    ),
  ];
}
