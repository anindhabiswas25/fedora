/**
 * tenant-policy-v1 verification (enterprise.private), after the generic core. The private data never
 * reaches the platform, so the evaluator cannot recompute: it checks what the customer's own gateway
 * attests, and says so.
 *
 *   gp.report    report.json and receipt.json well formed (aggregates only)        → REJECT MALFORMED_OUTPUT
 *   gp.scope     job, terms, gateway, policy, connector, operation, dataset agreed → REJECT SCOPE_MISMATCH
 *   gp.receipt   the receipt commits to report.json and is signed by the agreed    → REJECT UNSIGNED_EXECUTION
 *                gateway key
 *   gp.privacy   no reported group is smaller than minGroupSize; group-by matches  → REJECT PRIVACY_VIOLATION
 *   gp.summary   the manifest summary and outputHash match                         → REJECT SUMMARY_MISMATCH
 *
 * The outcome establishes signature, policy, aggregate-only output and the privacy threshold, and states
 * that the correctness of the private computation is not assessed: that rests on the customer's gateway.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import { recoverMessageAddress } from "viem";
import {
  type GatewayInput,
  type GatewayReceipt,
  type GatewayReport,
  gatewaySummaryOf,
  RECEIPT_FILE,
  REPORT_FILE,
} from "./gateway-report.ts";
import { GATEWAY_SCHEMAS } from "./schemas.ts";

export type GatewayEnvironment = Record<string, never>;

const ORDER = [
  "MALFORMED_OUTPUT",
  "SCOPE_MISMATCH",
  "UNSIGNED_EXECUTION",
  "PRIVACY_VIOLATION",
  "SUMMARY_MISMATCH",
] as const;

const parse = (b: Uint8Array | undefined) => {
  if (!b || b.length > 1_048_576) return null;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(b));
  } catch {
    return null;
  }
};

export async function verifyGateway(
  ctx: VerifyContext<GatewayEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as GatewayInput;
  const checks: CheckResult[] = [];
  const add = (id: string, ok: boolean, reasonCode: string, detail: string) =>
    checks.push({
      id,
      result: ok ? "PASS" : "FAIL",
      reasonCode: ok ? "OK" : reasonCode,
      evidenceRefs: [REPORT_FILE, RECEIPT_FILE],
      ...(ok ? {} : { detail: detail.slice(0, 1900) }),
    });

  const reportBytes = ctx.files.get(REPORT_FILE) as Uint8Array;
  const report = parse(reportBytes) as GatewayReport | null;
  const receipt = parse(ctx.files.get(RECEIPT_FILE)) as GatewayReceipt | null;
  const issues = [
    ...(report === null
      ? ["report.json: not JSON"]
      : payloadIssues(GATEWAY_SCHEMAS.output, report)),
    ...(receipt === null
      ? ["receipt.json: not JSON"]
      : payloadIssues(GATEWAY_SCHEMAS.receipt, receipt)),
  ];
  add("gp.report", issues.length === 0, "MALFORMED_OUTPUT", issues.join("; "));
  if (issues.length > 0 || !report || !receipt)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };

  const lower = (s: string) => s.toLowerCase();
  const scope: string[] = [];
  if (report.jobId !== lower(ctx.agreement.jobId)) scope.push("jobId");
  if (report.termsHash !== lower(termsHash(ctx.agreement))) scope.push("termsHash");
  if (lower(report.gateway) !== lower(input.gateway)) scope.push("gateway");
  if (report.policyHash !== input.policyHash) scope.push("policyHash");
  if (report.connector !== input.connector) scope.push("connector");
  if (report.operation !== input.operation) scope.push("operation");
  if (report.datasetRef !== input.datasetRef) scope.push("datasetRef");
  add(
    "gp.scope",
    scope.length === 0,
    "SCOPE_MISMATCH",
    `differs from the agreement: ${scope.join(", ")}`,
  );

  let signer: string | null = null;
  if (receipt.reportSha256 === sha256Label(reportBytes)) {
    signer = await recoverMessageAddress({
      message: receipt.reportSha256,
      signature: receipt.signature as `0x${string}`,
    }).catch(() => null);
  }
  add(
    "gp.receipt",
    signer !== null &&
      lower(signer) === lower(input.gateway) &&
      lower(receipt.signer) === lower(input.gateway),
    "UNSIGNED_EXECUTION",
    "the receipt does not commit to report.json or is not signed by the agreed gateway key",
  );

  const small = report.result.groups.filter((g) => g.count < input.minGroupSize).map((g) => g.key);
  const sumKeys = report.result.groups.flatMap((g) => Object.keys(g.sums));
  const foreign = sumKeys.filter((k) => !input.params.sum.includes(k));
  add(
    "gp.privacy",
    small.length === 0 && foreign.length === 0,
    "PRIVACY_VIOLATION",
    `groups below ${input.minGroupSize} rows: ${small.length}; columns not agreed: ${[...new Set(foreign)].join(", ")}`,
  );

  add(
    "gp.summary",
    canonicalize(ctx.evidence.summary) === canonicalize(gatewaySummaryOf(report)) &&
      ctx.evidence.outputHash === sha256Label(reportBytes),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );

  const failed = ORDER.find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };
  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      ...gatewaySummaryOf(report),
      attestedBy: lower(input.gateway),
      established: [
        "signed-by-the-agreed-gateway",
        "under-the-agreed-gateway-policy",
        "aggregate-only-output",
        "privacy-threshold-applied",
      ],
      notAssessed: ["correctness-of-the-private-computation", "contents-of-the-private-data"],
    },
  };
}
