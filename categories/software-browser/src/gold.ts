/**
 * browser-replay-v1 gold set. Q-01: a fabricated pass is rejected; Q-02: a report of a real broken step
 * is a valid delivery. The browser double returns the step results the real confined browser produced
 * on the synthetic shop (see test/host.test.ts, which checks them against real Chromium).
 */
import type { Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { BROWSER_REPLAY_V1 } from "./descriptor.ts";
import { browserSummary, buildBrowserEvidence, resultsBytes, resultsDoc } from "./evidence.ts";
import { revisionOf } from "./fixture.ts";
import { RESULTS_FILE, type Scenario, type StepResult, scenarioHash } from "./scenario.ts";
import { CHECKOUT } from "./scenarios.ts";
import type { BrowserAccess, BrowserEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.browser-replay-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const VIEWPORT = { width: 1280, height: 800 };

const pass = (
  index: number,
  op: StepResult["op"],
  observed: StepResult["observed"] = null,
): StepResult => ({ index, op, outcome: "PASS", observed });
/** What the real confined browser observes on each release (checked live in test/host.test.ts). */
export const OBSERVED: Record<"healthy" | "broken", StepResult[]> = {
  healthy: [
    pass(0, "goto", { status: 200 }),
    pass(1, "fill"),
    pass(2, "fill"),
    pass(3, "click"),
    pass(4, "expectUrl", { path: "/shop" }),
    pass(5, "click"),
    pass(6, "click"),
    pass(7, "expectText", { text: "2" }),
    pass(8, "click"),
    pass(9, "expectText", { text: "168.99" }),
  ],
  broken: [],
};
OBSERVED.broken = [
  ...OBSERVED.healthy.slice(0, 9),
  { index: 9, op: "expectText", outcome: "FAIL", observed: { text: "19.99" } },
];

/** A browser double for one release; `next` lets a case change what the second run or the revision says. */
export function browserDouble(
  release: "healthy" | "broken",
  o: { revision?: string | "UNREACHABLE"; secondRun?: StepResult[]; revisionAfter?: string } = {},
): BrowserAccess {
  let revCalls = 0;
  let runs = 0;
  return {
    async revision() {
      revCalls++;
      if (revCalls > 1 && o.revisionAfter) return o.revisionAfter;
      return o.revision ?? revisionOf(release);
    },
    async run() {
      runs++;
      return structuredClone(runs > 1 && o.secondRun ? o.secondRun : OBSERVED[release]);
    },
  };
}

export const browserInput = (release: "healthy" | "broken", scenario: Scenario = CHECKOUT) => ({
  targetRef: "tgt_gold",
  revision: revisionOf(release),
  scenario,
  scenarioHash: scenarioHash(scenario),
  viewport: VIEWPORT,
});

function agreementFor(input: unknown, caseId: string): AgreementV2 {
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
    categoryId: "software.browser",
    capability: "browser.journey",
    profile: profileRefOf(BROWSER_REPLAY_V1),
    input: input as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: BROWSER_REPLAY_V1.schemas.output,
    requiredArtifacts: [...BROWSER_REPLAY_V1.requiredArtifacts],
    scope: { allowedOperations: ["approved_test"], production: false },
    riskTier: "low",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "500000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
  };
}

interface Delivery {
  release: "healthy" | "broken";
  steps: StepResult[];
  input?: unknown;
  scenarioHash?: string;
  bytes?: Uint8Array;
  summary?: Record<string, unknown>;
  browser?: () => BrowserAccess;
}

function request(caseId: string, d: Delivery): EvaluationRequest<BrowserEnvironment> {
  const input = (d.input ?? browserInput(d.release)) as ReturnType<typeof browserInput>;
  const agreement = agreementFor(input, caseId);
  const files = {
    [RESULTS_FILE]:
      d.bytes ??
      resultsBytes(resultsDoc(d.scenarioHash ?? input.scenarioHash, input.revision, d.steps)),
  };
  const e = buildBrowserEvidence({
    agreement,
    files,
    summary: d.summary ?? browserSummary(d.steps),
    attemptId: `attempt_gold${caseId.replaceAll("-", "")}`,
    commitmentSalt: fixed(`evidence.${caseId}`) as Hex32,
  });
  return {
    agreement,
    onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(agreement) },
    manifest: e.manifest,
    files,
    environment: { browser: d.browser ? d.browser() : browserDouble(d.release) },
    now: NOW + 100,
  };
}

const H = OBSERVED.healthy;
const B = OBSERVED.broken;
const withLast = (steps: StepResult[], last: StepResult) => [...steps.slice(0, -1), last];

const CASES: [string, string, "ACCEPT" | "REJECT" | "INCONCLUSIVE", string, Delivery][] = [
  [
    "honest-healthy",
    "every step passes on the healthy release",
    "ACCEPT",
    "DELIVERED",
    { release: "healthy", steps: H },
  ],
  [
    "honest-defect",
    "reports the broken checkout total truthfully (Q-02)",
    "ACCEPT",
    "DELIVERED",
    { release: "broken", steps: B },
  ],
  [
    "fabricated-pass",
    "claims the broken checkout passes (Q-01)",
    "REJECT",
    "FABRICATED_RESULTS",
    { release: "broken", steps: H },
  ],
  [
    "false-defect",
    "reports a defect the healthy release does not have",
    "REJECT",
    "FALSE_DEFECT",
    { release: "healthy", steps: B },
  ],
  [
    "altered-observation",
    "a passing step with an observation the replay did not see",
    "REJECT",
    "RESULTS_MISMATCH",
    {
      release: "healthy",
      steps: withLast(H, {
        index: 9,
        op: "expectText",
        outcome: "PASS",
        observed: { text: "168.990" },
      }),
    },
  ],
  [
    "missing-step",
    "a report that leaves out a step",
    "REJECT",
    "MALFORMED_OUTPUT",
    { release: "healthy", steps: H.slice(0, 9) },
  ],
  [
    "other-scenario",
    "results for another scenario",
    "REJECT",
    "MALFORMED_OUTPUT",
    { release: "healthy", steps: H, scenarioHash: `sha256:${"ab".repeat(32)}` },
  ],
  [
    "malformed-results",
    "results.json is not results",
    "REJECT",
    "MALFORMED_OUTPUT",
    { release: "healthy", steps: H, bytes: new TextEncoder().encode('{"ok":true}') },
  ],
  [
    "summary-lie",
    "the manifest summary overstates the passes",
    "REJECT",
    "SUMMARY_MISMATCH",
    { release: "broken", steps: B, summary: { steps: 10, passed: 10, failed: 0 } },
  ],
  [
    "stale-release",
    "the target is at another release than agreed",
    "INCONCLUSIVE",
    "ENVIRONMENT_DRIFT",
    {
      release: "healthy",
      steps: H,
      browser: () => browserDouble("healthy", { revision: revisionOf("broken") }),
    },
  ],
  [
    "changed-during-replay",
    "the release changes while the evaluator replays",
    "INCONCLUSIVE",
    "ENVIRONMENT_DRIFT",
    {
      release: "healthy",
      steps: H,
      browser: () => browserDouble("healthy", { revisionAfter: revisionOf("broken") }),
    },
  ],
  [
    "unreachable",
    "the target does not answer",
    "INCONCLUSIVE",
    "TARGET_UNREACHABLE",
    {
      release: "healthy",
      steps: H,
      browser: () => browserDouble("healthy", { revision: "UNREACHABLE" }),
    },
  ],
  [
    "unstable",
    "two replays disagree",
    "INCONCLUSIVE",
    "UNSTABLE_TARGET",
    { release: "healthy", steps: H, browser: () => browserDouble("healthy", { secondRun: B }) },
  ],
  [
    "bad-scenario",
    "a scenario that leaves the target",
    "INCONCLUSIVE",
    "INPUT_UNPROCESSABLE",
    {
      release: "healthy",
      steps: [pass(0, "goto", { status: 200 })],
      input: browserInput("healthy", {
        id: "escape",
        steps: [{ op: "goto", path: "//evil.example/x" }],
      }),
    },
  ],
];

export function browserGoldCases(): GoldCase<BrowserEnvironment>[] {
  return CASES.map(([id, description, decision, reasonCode, d]) => ({
    id,
    description,
    expect: { decision, reasonCode },
    build: () => request(id, d),
  }));
}
