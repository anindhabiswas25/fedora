/**
 * compute-replay-v1 gold set: deliveries whose correct verdict is fixed in advance. C-01: a wrong
 * deterministic computation is rejected by independent recomputation.
 */
import { canonicalize, type Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { type ComputeInput, type ComputeResults, RESULTS_FILE, runComputation } from "./compute.ts";
import { SALES_BY_REGION, SALES_STATS, SENSOR_STATS } from "./datasets.ts";
import { COMPUTE_REPLAY_V1 } from "./descriptor.ts";
import { buildComputeEvidence, outputsOf, resultsBytes } from "./evidence.ts";
import type { ComputeEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.compute-replay-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const utf8 = (s: string) => new TextEncoder().encode(s);

function agreementFor(input: ComputeInput, caseId: string, toleranceUnits = 0): AgreementV2 {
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
    categoryId: "compute.batch",
    capability: input.computation === "stats-v1" ? "compute.statistics" : "compute.aggregate",
    profile: profileRefOf(COMPUTE_REPLAY_V1),
    input: input as unknown as AgreementV2["input"],
    acceptance: toleranceUnits ? { toleranceUnits } : {},
    outputSchemaRef: COMPUTE_REPLAY_V1.schemas.output,
    requiredArtifacts: [...COMPUTE_REPLAY_V1.requiredArtifacts],
    scope: { allowedOperations: ["compute"], production: false },
    riskTier: "low",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "300000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
  };
}

type Tamper = (r: ComputeResults) => { bytes?: Uint8Array; summary?: Record<string, unknown> };

function request(
  input: ComputeInput,
  caseId: string,
  tamper: Tamper = () => ({}),
  toleranceUnits = 0,
): EvaluationRequest<ComputeEnvironment> {
  const agreement = agreementFor(input, caseId, toleranceUnits);
  const honest = runComputation(input);
  const t = tamper(honest);
  const files = { [RESULTS_FILE]: t.bytes ?? resultsBytes(honest) };
  const summary = t.summary ?? {
    computation: honest.computation,
    inputRows: honest.inputRows,
    outputs: outputsOf(honest),
  };
  const e = buildComputeEvidence({
    agreement,
    files,
    summary,
    attemptId: `attempt_gold${caseId.replaceAll("-", "")}`,
    commitmentSalt: fixed(`evidence.${caseId}`) as Hex32,
  });
  return {
    agreement,
    onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(agreement) },
    manifest: e.manifest,
    files,
    environment: {},
    now: NOW + 100,
  };
}

/** The honest results with one value changed. */
const edit = (r: ComputeResults, f: (res: any) => void) => {
  const c = structuredClone(r);
  f(c.results);
  return { bytes: utf8(canonicalize(c)) };
};

const gold = (
  id: string,
  description: string,
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE",
  reasonCode: string,
  build: () => EvaluationRequest<ComputeEnvironment>,
): GoldCase<ComputeEnvironment> => ({ id, description, expect: { decision, reasonCode }, build });

export function computeGoldCases(): GoldCase<ComputeEnvironment>[] {
  return [
    gold("honest-stats", "statistics recomputed exactly", "ACCEPT", "DELIVERED", () =>
      request(SALES_STATS, "honest-stats"),
    ),
    gold("honest-groups", "grouped sums recomputed exactly", "ACCEPT", "DELIVERED", () =>
      request(SALES_BY_REGION, "honest-groups"),
    ),
    gold("honest-sensor", "odd count, negatives, an empty column", "ACCEPT", "DELIVERED", () =>
      request(SENSOR_STATS, "honest-sensor"),
    ),
    gold(
      "within-tolerance",
      "one last-place unit off, agreed tolerance 1",
      "ACCEPT",
      "DELIVERED",
      () =>
        request(
          SALES_STATS,
          "within-tolerance",
          (r) => edit(r, (x) => (x.columns.amount.mean = "48.1964")),
          1,
        ),
    ),
    gold("wrong-mean", "a wrong mean (C-01)", "REJECT", "RESULT_MISMATCH", () =>
      request(SALES_STATS, "wrong-mean", (r) =>
        edit(r, (x) => (x.columns.amount.mean = "48.2000")),
      ),
    ),
    gold(
      "off-by-one-unit",
      "one last-place unit off, no tolerance",
      "REJECT",
      "RESULT_MISMATCH",
      () =>
        request(SALES_STATS, "off-by-one-unit", (r) =>
          edit(r, (x) => (x.columns.amount.mean = "48.1964")),
        ),
    ),
    gold(
      "float-variance",
      "variance computed in floating point and truncated",
      "REJECT",
      "RESULT_MISMATCH",
      () =>
        request(SENSOR_STATS, "float-variance", (r) =>
          edit(r, (x) => (x.columns.t.variance = "12.034999")),
        ),
    ),
    gold("wrong-group-sum", "a group's sum is wrong (C-01)", "REJECT", "RESULT_MISMATCH", () =>
      request(SALES_BY_REGION, "wrong-group-sum", (r) =>
        edit(r, (x) => (x.groups[0].sums.amount = "0.00")),
      ),
    ),
    gold("missing-group", "a group is left out", "REJECT", "RESULT_MISMATCH", () =>
      request(SALES_BY_REGION, "missing-group", (r) => edit(r, (x) => x.groups.pop())),
    ),
    gold("wrong-count", "a count includes the missing value", "REJECT", "RESULT_MISMATCH", () =>
      request(SALES_STATS, "wrong-count", (r) => edit(r, (x) => (x.columns.amount.count += 1))),
    ),
    gold("other-computation", "a different computation was run", "REJECT", "RESULT_MISMATCH", () =>
      request(SALES_STATS, "other-computation", (r) => ({
        bytes: utf8(canonicalize({ ...r, scale: 2 })),
      })),
    ),
    gold("malformed-results", "results.json is not results", "REJECT", "MALFORMED_OUTPUT", () =>
      request(SALES_STATS, "malformed-results", () => ({ bytes: utf8('{"ok":true}') })),
    ),
    gold(
      "summary-lie",
      "the manifest summary misstates the outputs",
      "REJECT",
      "SUMMARY_MISMATCH",
      () =>
        request(SALES_STATS, "summary-lie", (r) => ({
          summary: { computation: r.computation, inputRows: r.inputRows, outputs: 1 },
        })),
    ),
    gold(
      "unprocessable-input",
      "a value is not a decimal",
      "INCONCLUSIVE",
      "INPUT_UNPROCESSABLE",
      () => {
        const bad: ComputeInput = {
          ...SENSOR_STATS,
          dataset: { rows: [...SENSOR_STATS.dataset.rows, { t: "1e3", h: "" }] },
        };
        const req = request(SENSOR_STATS, "unprocessable-input");
        const agreement = agreementFor(bad, "unprocessable-input");
        const e = buildComputeEvidence({
          agreement,
          files: req.files,
          summary: (req.manifest as { summary: Record<string, unknown> }).summary,
          attemptId: "attempt_goldunprocessableinput",
          commitmentSalt: fixed("evidence.unprocessable-input") as Hex32,
        });
        return {
          ...req,
          agreement,
          manifest: e.manifest,
          onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(agreement) },
        };
      },
    ),
  ];
}
