/**
 * The gateway's local policy (plan Step 14; PRD v2 §19.2). It lives only on the customer's side; the buyer
 * agrees to its exact sha256 (`policyHash` in the agreement), so the gateway runs under nothing else.
 */
import { canonicalize, sha256Label } from "@fedora/domain";

export interface ConnectorPolicy {
  /** The only connector kind built: read-only CSV files under the gateway's data directory. */
  kind: "csv-file";
  allowedOperations: "aggregate"[];
  /** datasetRef → path relative to the data directory. */
  datasets: Record<string, string>;
}

export interface GatewayPolicy {
  type: "fedora.gateway-policy";
  schemaVersion: "1.0";
  gatewayId: string;
  connectors: Record<string, ConnectorPolicy>;
  /** The lowest group size the gateway ever reports (it refuses agreements asking for less). */
  minGroupSize: number;
  /** Outbound hosts besides the Fedora API: none for csv-file connectors. */
  egress: string[];
}

export const policyHashOf = (p: GatewayPolicy) => sha256Label(canonicalize(p as never));

const NAME = /^[a-z][a-z0-9_-]{0,63}$/;
const REL_PATH = /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

export function gatewayPolicyIssues(p: GatewayPolicy): string[] {
  const issues: string[] = [];
  if (p.type !== "fedora.gateway-policy" || p.schemaVersion !== "1.0")
    issues.push("not a gateway policy 1.0");
  if (!Number.isInteger(p.minGroupSize) || p.minGroupSize < 2)
    issues.push("minGroupSize must be an integer >= 2");
  if (!Array.isArray(p.egress) || p.egress.length > 0)
    issues.push("csv-file connectors need no egress");
  for (const [name, c] of Object.entries(p.connectors ?? {})) {
    if (!NAME.test(name)) issues.push(`connector name ${name}`);
    if (c.kind !== "csv-file") issues.push(`${name}: only csv-file connectors exist`);
    for (const [ref, path] of Object.entries(c.datasets ?? {})) {
      if (!NAME.test(ref)) issues.push(`${name}: dataset name ${ref}`);
      if (!REL_PATH.test(path))
        issues.push(`${name}: dataset path ${path} must be relative, without ..`);
    }
  }
  return issues;
}
