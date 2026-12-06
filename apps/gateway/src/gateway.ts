/**
 * The customer gateway (plan Step 14; PRD v2 §19.2; ADR-016). Runs inside the customer's network and is
 * outbound-only: it polls Fedora for jobs through the provider SDK and opens no port. For each job it:
 *
 *   1. checks the job against its LOCAL policy before touching any data: the profile, its own gateway key,
 *      the agreed policy hash, an approved connector (E-02), an approved operation and dataset, and a
 *      privacy threshold no lower than its own; anything else is refused and recorded locally
 *   2. reads the dataset through the connector (read-only, confined to its data directory)
 *   3. keeps the raw evidence locally (retention directory) and commits to it by sha256
 *   4. returns only the redacted, aggregate-only report and a receipt signed with its gateway key
 *
 * The gateway key and the data never leave this process; the provider key (quotes, on-chain submission)
 * is separate. If the gateway is offline, nothing else runs the job: it expires and the vault is refunded.
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildReport,
  type GatewayInput,
  type GatewayReceipt,
  gatewaySummaryOf,
  RECEIPT_FILE,
  REPORT_FILE,
  reportBytesOf,
  reportShaOf,
} from "@fedora/category-enterprise-private";
import { canonicalize } from "@fedora/domain";
import type { HandlerResultV2, JobContextV2 } from "@fedora/provider-sdk";
import { termsHash } from "@fedora/qday";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { appendAudit } from "./audit.ts";
import { type GatewayPolicy, gatewayPolicyIssues, policyHashOf } from "./policy.ts";

export const GATEWAY_VERSION = "fedora-gateway/0.1.0";

export interface GatewayOptions {
  policy: GatewayPolicy;
  /** Root of the local datasets the connectors may read. */
  dataDir: string;
  /** Where raw evidence is kept (never uploaded). */
  retentionDir: string;
  auditPath: string;
  /** The gateway's own signing key (receipts only). */
  gatewayKey: Hex;
}

export function createGatewayHandler(o: GatewayOptions) {
  const issues = gatewayPolicyIssues(o.policy);
  if (issues.length > 0) throw new Error(`invalid gateway policy: ${issues.join("; ")}`);
  const account = privateKeyToAccount(o.gatewayKey);
  const policyHash = policyHashOf(o.policy);
  mkdirSync(o.retentionDir, { recursive: true, mode: 0o700 });
  const dataRoot = realpathSync(o.dataDir);

  return {
    address: account.address,
    policyHash,
    async handle(job: JobContextV2): Promise<HandlerResultV2> {
      const a = job.agreement;
      const input = a.input as unknown as GatewayInput;
      const deny = (reasons: string[]): HandlerResultV2 => {
        appendAudit(o.auditPath, {
          at: new Date().toISOString(),
          jobId: a.jobId,
          decision: "DENY",
          reasons,
          connector: typeof input?.connector === "string" ? input.connector : null,
          datasetRef: typeof input?.datasetRef === "string" ? input.datasetRef : null,
        });
        return { refuse: reasons };
      };
      if (a.profile.id !== "tenant-policy-v1") return deny(["PROFILE_NOT_SUPPORTED"]);
      if (String(input.gateway).toLowerCase() !== account.address.toLowerCase())
        return deny(["NOT_THIS_GATEWAY"]);
      if (input.policyHash !== policyHash) return deny(["POLICY_MISMATCH"]);
      const connector = Object.hasOwn(o.policy.connectors, input.connector)
        ? o.policy.connectors[input.connector]
        : undefined;
      if (!connector) return deny(["CONNECTOR_NOT_APPROVED"]);
      if (!connector.allowedOperations.includes(input.operation))
        return deny(["OPERATION_NOT_APPROVED"]);
      const rel = Object.hasOwn(connector.datasets, input.datasetRef)
        ? connector.datasets[input.datasetRef]
        : undefined;
      if (!rel) return deny(["DATASET_NOT_APPROVED"]);
      if (input.minGroupSize < o.policy.minGroupSize) return deny(["PRIVACY_THRESHOLD_TOO_LOW"]);
      // Confined, read-only access: the resolved file must stay under the data directory.
      let csv: string;
      try {
        const file = realpathSync(path.join(dataRoot, rel));
        if (!file.startsWith(dataRoot + path.sep)) return deny(["DATASET_OUTSIDE_DATA_DIR"]);
        csv = readFileSync(file, "utf8");
      } catch {
        return deny(["DATASET_UNREADABLE"]);
      }
      const startedAt = new Date().toISOString();
      const report = buildReport({
        jobId: a.jobId,
        termsHash: termsHash(a),
        input,
        csv,
        gatewayVersion: GATEWAY_VERSION,
      });
      // Raw evidence stays here; only its digest leaves.
      writeFileSync(
        path.join(o.retentionDir, `${a.jobId}.json`),
        JSON.stringify({
          jobId: a.jobId,
          datasetRef: input.datasetRef,
          raw: csv,
          sha256: report.rawEvidenceSha256,
        }),
        { mode: 0o600 },
      );
      const reportBytes = reportBytesOf(report);
      const reportSha256 = reportShaOf(reportBytes);
      const receipt: GatewayReceipt = {
        type: "fedora.gateway-receipt",
        schemaVersion: "1.0",
        reportSha256,
        signer: account.address,
        signature: await account.signMessage({ message: reportSha256 }),
      };
      appendAudit(o.auditPath, {
        at: new Date().toISOString(),
        jobId: a.jobId,
        decision: "ALLOW",
        reasons: [],
        connector: input.connector,
        datasetRef: input.datasetRef,
        rawEvidenceSha256: report.rawEvidenceSha256,
        reportSha256,
      });
      return {
        files: {
          [REPORT_FILE]: { bytes: reportBytes, mediaType: "application/json" },
          [RECEIPT_FILE]: {
            bytes: new TextEncoder().encode(canonicalize(receipt as never)),
            mediaType: "application/json",
          },
        },
        summary: gatewaySummaryOf(report) as never,
        startedAt,
        endedAt: new Date().toISOString(),
        outputFile: REPORT_FILE,
      };
    },
  };
}
