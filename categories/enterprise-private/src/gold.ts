/**
 * tenant-policy-v1 gold set. A report signed by another key, for another dataset or policy, leaking a
 * small group or an unagreed column is rejected; an honest gateway report is accepted, with the private
 * computation marked as not assessed.
 */
import { canonicalize, type Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TENANT_POLICY_V1 } from "./descriptor.ts";
import { buildGatewayEvidence } from "./evidence.ts";
import {
  type GatewayInput,
  type GatewayReceipt,
  type GatewayReport,
  gatewaySummaryOf,
  RECEIPT_FILE,
  REPORT_FILE,
  reportBytesOf,
  reportShaOf,
} from "./gateway-report.ts";
import { buildReport, SYNTHETIC_PAYROLL } from "./runtime.ts";
import type { GatewayEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.tenant-policy-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const GATEWAY_KEY = fixed("gateway-key");
const OTHER_KEY = fixed("other-key");
const GATEWAY = privateKeyToAccount(GATEWAY_KEY).address;

export const PAYROLL_INPUT: GatewayInput = {
  gateway: GATEWAY,
  policyHash: `sha256:${"ab".repeat(32)}`,
  connector: "hr-warehouse",
  operation: "aggregate",
  datasetRef: "payroll-2026",
  params: { groupBy: "department", sum: ["salary", "bonus"] },
  minGroupSize: 3,
};

function agreementFor(input: GatewayInput, caseId: string): AgreementV2 {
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
    categoryId: "enterprise.private",
    capability: "private.service",
    profile: profileRefOf(TENANT_POLICY_V1),
    input: input as unknown as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: TENANT_POLICY_V1.schemas.output,
    requiredArtifacts: [...TENANT_POLICY_V1.requiredArtifacts],
    scope: { allowedOperations: ["gateway_aggregate"], production: false },
    riskTier: "supervised",
    runtimeTier: "private",
    retryLimit: 1,
    price: { worker: "300000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "confidential", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
  };
}

async function request(
  caseId: string,
  tamper: (r: GatewayReport) => GatewayReport = (r) => r,
  o: {
    key?: Hex;
    receiptFor?: (bytes: Uint8Array) => Uint8Array;
    input?: GatewayInput;
    summary?: object;
  } = {},
): Promise<EvaluationRequest<GatewayEnvironment>> {
  const input = o.input ?? PAYROLL_INPUT;
  const agreement = agreementFor(input, caseId);
  const report = tamper(
    buildReport({
      jobId: agreement.jobId,
      termsHash: termsHash(agreement),
      input: PAYROLL_INPUT,
      csv: SYNTHETIC_PAYROLL,
      gatewayVersion: "fedora-gateway/0.1.0",
    }),
  );
  const reportBytes = reportBytesOf(report);
  const sha = reportShaOf(o.receiptFor ? o.receiptFor(reportBytes) : reportBytes);
  const signer = privateKeyToAccount(o.key ?? GATEWAY_KEY);
  const receipt: GatewayReceipt = {
    type: "fedora.gateway-receipt",
    schemaVersion: "1.0",
    reportSha256: sha,
    signer: GATEWAY,
    signature: await signer.signMessage({ message: sha }),
  };
  const files = {
    [REPORT_FILE]: reportBytes,
    [RECEIPT_FILE]: new TextEncoder().encode(canonicalize(receipt as never)),
  };
  const e = buildGatewayEvidence({
    agreement,
    files,
    summary: (o.summary as Record<string, unknown>) ?? gatewaySummaryOf(report),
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

const gold = (
  id: string,
  description: string,
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE",
  reasonCode: string,
  build: () => Promise<EvaluationRequest<GatewayEnvironment>>,
): GoldCase<GatewayEnvironment> => ({ id, description, expect: { decision, reasonCode }, build });

export function gatewayGoldCases(): GoldCase<GatewayEnvironment>[] {
  return [
    gold(
      "honest",
      "aggregates by department; the single-person legal group suppressed",
      "ACCEPT",
      "DELIVERED",
      () => request("honest"),
    ),
    gold(
      "honest-higher-threshold",
      "a higher threshold suppresses more, honestly",
      "ACCEPT",
      "DELIVERED",
      () =>
        request(
          "honest-higher-threshold",
          (r) => ({ ...r, result: { ...r.result, groups: [], suppressedGroups: 3 } }),
          { input: { ...PAYROLL_INPUT, minGroupSize: 4 } },
        ),
    ),
    gold(
      "other-key",
      "signed by a key that is not the agreed gateway",
      "REJECT",
      "UNSIGNED_EXECUTION",
      () => request("other-key", undefined, { key: OTHER_KEY }),
    ),
    gold(
      "receipt-for-other-report",
      "a valid signature over a different report",
      "REJECT",
      "UNSIGNED_EXECUTION",
      () =>
        request("receipt-for-other-report", undefined, {
          receiptFor: () => new TextEncoder().encode("{}"),
        }),
    ),
    gold("other-dataset", "the report is for another dataset", "REJECT", "SCOPE_MISMATCH", () =>
      request("other-dataset", (r) => ({ ...r, datasetRef: "payroll-2025" })),
    ),
    gold("other-policy", "run under another gateway policy", "REJECT", "SCOPE_MISMATCH", () =>
      request("other-policy", (r) => ({ ...r, policyHash: `sha256:${"cd".repeat(32)}` })),
    ),
    gold("other-connector", "run through another connector", "REJECT", "SCOPE_MISMATCH", () =>
      request("other-connector", (r) => ({ ...r, connector: "crm-export" })),
    ),
    gold(
      "small-group-leak",
      "a one-person group reported (a salary leak)",
      "REJECT",
      "PRIVACY_VIOLATION",
      () =>
        request("small-group-leak", (r) => ({
          ...r,
          result: {
            ...r.result,
            groups: [
              ...r.result.groups,
              { key: "legal", count: 1, sums: { salary: "9900", bonus: "1000" } },
            ],
            suppressedGroups: 0,
          },
        })),
    ),
    gold(
      "unagreed-column",
      "a column the agreement did not ask for",
      "REJECT",
      "PRIVACY_VIOLATION",
      () =>
        request("unagreed-column", (r) => ({
          ...r,
          result: {
            ...r.result,
            groups: r.result.groups.map((g) => ({ ...g, sums: { ...g.sums, ssn_total: "1" } })),
          },
        })),
    ),
    gold(
      "row-level-field",
      "a raw row smuggled into the report",
      "REJECT",
      "MALFORMED_OUTPUT",
      () =>
        request(
          "row-level-field",
          (r) => ({ ...r, rows: [["Canary-Gus Example", "9900"]] }) as never,
        ),
    ),
    gold("summary-lie", "the manifest overstates the groups", "REJECT", "SUMMARY_MISMATCH", () =>
      request("summary-lie", undefined, { summary: { rows: 7, groups: 9, suppressedGroups: 0 } }),
    ),
  ];
}
