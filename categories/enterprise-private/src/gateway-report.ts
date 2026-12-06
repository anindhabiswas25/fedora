/**
 * tenant-policy-v1 rules (part of the codeHash): the redacted report a customer gateway returns, its
 * signed receipt, and the privacy threshold. Raw private data never appears in either; the gateway keeps
 * it locally and commits to it only by sha256.
 */
import { canonicalize, sha256Label } from "@fedora/domain";

export const REPORT_FILE = "report.json";
export const RECEIPT_FILE = "receipt.json";

export interface GatewayInput {
  /** The gateway's signing address (its key never leaves the customer's network). */
  gateway: string;
  /** sha256 of the gateway's local policy (JCS), agreed by the buyer. */
  policyHash: string;
  connector: string;
  operation: "aggregate";
  /** A name the gateway resolves locally; the data itself is never in the agreement. */
  datasetRef: string;
  params: { groupBy: string; sum: string[] };
  /** Groups with fewer rows are suppressed (k-anonymity threshold). */
  minGroupSize: number;
}

export interface GatewayReport {
  type: "fedora.gateway-report";
  schemaVersion: "1.0";
  jobId: string;
  termsHash: string;
  gateway: string;
  policyHash: string;
  connector: string;
  operation: "aggregate";
  datasetRef: string;
  gatewayVersion: string;
  result: {
    rows: number;
    groups: { key: string; count: number; sums: Record<string, string> }[];
    suppressedGroups: number;
  };
  /** sha256 of the raw evidence the gateway retains locally. */
  rawEvidenceSha256: string;
  rawRetainedLocally: true;
}

export interface GatewayReceipt {
  type: "fedora.gateway-receipt";
  schemaVersion: "1.0";
  reportSha256: string;
  signer: string;
  /** EIP-191 signature by the gateway key over the UTF-8 string reportSha256. */
  signature: string;
}

export const reportBytesOf = (r: GatewayReport) =>
  new TextEncoder().encode(canonicalize(r as never));
export const reportShaOf = (bytes: Uint8Array) => sha256Label(bytes);
export const gatewaySummaryOf = (r: GatewayReport) => ({
  rows: r.result.rows,
  groups: r.result.groups.length,
  suppressedGroups: r.result.suppressedGroups,
});
