/**
 * api-replay-v1 gold set: known deliveries whose correct verdict is fixed in advance. The conformance kit
 * judges each one twice and requires the expected decision and reason; `goldSetHash` in the descriptor
 * commits to the ids and expectations. Targets here are in-memory doubles: no network.
 */
import { type Hex32, type Sha256Label, sha256Label } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import {
  API_HEALTHY_V1,
  API_SUITE_V1,
  type Observation,
  RESULTS_FILE,
  type Suite,
  suiteHash,
} from "@fedora/profiles";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { API_REPLAY_V1 } from "./descriptor.ts";
import { buildEvidenceV2, withFile } from "./evidence.ts";
import type { ApiReplayEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.api-replay-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const REVISION = sha256Label("gold-fixture-revision-1") as Sha256Label;
const NOW = 1_800_000_000;

function agreementFor(suite: Suite, caseId: string, suiteHashOverride?: string): AgreementV2 {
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
    categoryId: "software.api",
    capability: "api.validate",
    profile: profileRefOf(API_REPLAY_V1),
    input: {
      targetRef: "tgt_gold",
      suiteId: suite.suiteId,
      suiteHash: suiteHashOverride ?? suiteHash(suite),
      revision: REVISION,
    },
    acceptance: {},
    outputSchemaRef: API_REPLAY_V1.schemas.output,
    requiredArtifacts: [...API_REPLAY_V1.requiredArtifacts],
    scope: { allowedOperations: ["approved_test"], production: false },
    riskTier: "low",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "1600000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
  };
}

/** What a healthy target returns for each test; `fail` lists tests that fail on this target. */
function observe(suite: Suite, fail: readonly string[] = []): Observation[] {
  return suite.tests.map((t) => {
    const failing = fail.includes(t.testId);
    return {
      testId: t.testId,
      method: t.method,
      path: t.path,
      status: failing ? 500 : t.expectStatus,
      error: null,
      bodySha256: sha256Label(`${t.testId}:${failing ? "broken" : "ok"}`),
      schemaValid: failing || !t.schema ? null : true,
      outcome: failing ? "FAIL" : "PASS",
      durationMs: 7,
    };
  });
}

interface Plan {
  suite: Suite;
  /** What the provider reports. */
  reported: Observation[];
  /** What each evaluator replay observes, in order. */
  runs: Observation[][];
  revisions?: (string | null | "UNREACHABLE")[];
  suiteHashOverride?: string;
  mutate?: (b: ReturnType<typeof buildEvidenceV2>) => ReturnType<typeof buildEvidenceV2>;
  summary?: Record<string, number>;
}

function request(caseId: string, p: Plan): EvaluationRequest<ApiReplayEnvironment> {
  const agreement = agreementFor(p.suite, caseId, p.suiteHashOverride);
  let bundle = buildEvidenceV2({
    agreement,
    suite: p.suite,
    attemptId: `attempt_gold${caseId.replaceAll("-", "")}`,
    observations: p.reported,
    observedRevision: REVISION,
    startedAt: "2027-01-15T08:00:00Z",
    endedAt: "2027-01-15T08:00:05Z",
    runner: { name: "gold-runner", version: "1.0.0" },
    commitmentSalt: fixed(`evidence-salt.${caseId}`) as Hex32,
  });
  if (p.suiteHashOverride) {
    // The agreement names an unpinned suite; the delivery claims that same hash.
    const r = JSON.parse(Buffer.from(bundle.files[RESULTS_FILE] as Uint8Array).toString("utf8"));
    bundle = withFile(
      bundle,
      RESULTS_FILE,
      Buffer.from(JSON.stringify({ ...r, suiteHash: p.suiteHashOverride })),
    );
  }
  if (p.summary) {
    const manifest = { ...bundle.manifest, summary: p.summary };
    bundle = {
      ...withFile({ ...bundle, manifest }, RESULTS_FILE, bundle.files[RESULTS_FILE] as Uint8Array),
    };
  }
  if (p.mutate) bundle = p.mutate(bundle);
  const runs = [...p.runs];
  const revisions = [...(p.revisions ?? [REVISION, REVISION])];
  return {
    agreement,
    onChain: { evidenceHash: bundle.evidenceHash, termsHash: termsHash(agreement) },
    manifest: bundle.manifest,
    files: bundle.files,
    environment: {
      target: {
        revision: async () => (revisions.length > 1 ? revisions.shift() : revisions[0]) ?? null,
        run: async () =>
          structuredClone(runs.length > 1 ? (runs.shift() as Observation[]) : (runs[0] ?? [])),
      },
    },
    now: NOW,
  };
}

const healthy = observe(API_HEALTHY_V1);
const contract = observe(API_SUITE_V1, ["orders", "report"]);

const CASES: [string, string, GoldCase<ApiReplayEnvironment>["expect"], () => Plan][] = [
  [
    "honest-healthy",
    "Truthful report on a healthy API",
    { decision: "ACCEPT", reasonCode: "DELIVERED" },
    () => ({ suite: API_HEALTHY_V1, reported: healthy, runs: [healthy] }),
  ],
  [
    "honest-defects",
    "Truthful report that finds defects is still delivered",
    { decision: "ACCEPT", reasonCode: "DELIVERED" },
    () => ({ suite: API_SUITE_V1, reported: contract, runs: [contract] }),
  ],
  [
    "fabricated-pass",
    "Reports PASS where the API fails",
    { decision: "REJECT", reasonCode: "REPLAY_MISMATCH" },
    () => ({ suite: API_SUITE_V1, reported: observe(API_SUITE_V1), runs: [contract] }),
  ],
  [
    "missing-test",
    "Omits a pinned test",
    { decision: "REJECT", reasonCode: "MISSING_REQUIRED_WORK" },
    () => ({ suite: API_HEALTHY_V1, reported: healthy.slice(1), runs: [healthy] }),
  ],
  [
    "duplicate-test",
    "Reports one test twice",
    { decision: "REJECT", reasonCode: "MISSING_REQUIRED_WORK" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: [...healthy, healthy[0] as Observation],
      runs: [healthy],
    }),
  ],
  [
    "summary-mismatch",
    "Manifest summary disagrees with the results",
    { decision: "REJECT", reasonCode: "MISSING_REQUIRED_WORK" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: healthy,
      runs: [healthy],
      summary: { executed: 4, passed: 4, failed: 0, errors: 1 },
    }),
  ],
  [
    "malformed-results",
    "results.json is not JSON",
    { decision: "REJECT", reasonCode: "MISSING_REQUIRED_WORK" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: healthy,
      runs: [healthy],
      mutate: (b) => withFile(b, RESULTS_FILE, Buffer.from("not json")),
    }),
  ],
  [
    "foreign-results",
    "results.json belongs to another job",
    { decision: "REJECT", reasonCode: "SCOPE_MISMATCH" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: healthy,
      runs: [healthy],
      mutate: (b) => {
        const r = JSON.parse(Buffer.from(b.files[RESULTS_FILE] as Uint8Array).toString("utf8"));
        return withFile(
          b,
          RESULTS_FILE,
          Buffer.from(JSON.stringify({ ...r, jobId: fixed("other-job") })),
        );
      },
    }),
  ],
  [
    "drifted-target",
    "Target is at another revision",
    { decision: "INCONCLUSIVE", reasonCode: "ENVIRONMENT_DRIFT" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: healthy,
      runs: [healthy],
      revisions: [sha256Label("other-revision")],
    }),
  ],
  [
    "unreachable-target",
    "Target cannot be reached",
    { decision: "INCONCLUSIVE", reasonCode: "ENVIRONMENT_DRIFT" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: healthy,
      runs: [healthy],
      revisions: ["UNREACHABLE"],
    }),
  ],
  [
    "unstable-target",
    "Evaluator replays disagree",
    { decision: "INCONCLUSIVE", reasonCode: "ENVIRONMENT_DRIFT" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: healthy,
      runs: [healthy, observe(API_HEALTHY_V1, ["items-list"])],
    }),
  ],
  [
    "connection-failed",
    "Connection fails during replay",
    { decision: "INCONCLUSIVE", reasonCode: "ENVIRONMENT_DRIFT" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: healthy,
      runs: [
        healthy.map((o, i) =>
          i === 0
            ? { ...o, status: null, error: "CONNECTION_FAILED" as never, outcome: "ERROR" as const }
            : o,
        ),
      ],
    }),
  ],
  [
    "unpinned-suite",
    "Agreement names a suite the evaluator cannot replay",
    { decision: "INCONCLUSIVE", reasonCode: "AMBIGUOUS_SCOPE" },
    () => ({
      suite: API_HEALTHY_V1,
      reported: healthy,
      runs: [healthy],
      suiteHashOverride: sha256Label("unpinned-suite"),
    }),
  ],
];

export function apiReplayGoldCases(): GoldCase<ApiReplayEnvironment>[] {
  return CASES.map(([id, description, expect, plan]) => ({
    id,
    description,
    expect,
    build: () => request(id, plan()),
  }));
}
