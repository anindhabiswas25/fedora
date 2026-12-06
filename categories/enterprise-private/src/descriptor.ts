import type { ProfileVersionDocument } from "@fedora/schemas";
import { schemaRefOf } from "@fedora/schemas";
import { GATEWAY_SCHEMAS } from "./schemas.ts";

/**
 * tenant-policy-v1 1.0.0 (plan Step 14), the enterprise.private profile: a customer gateway's signed,
 * redacted execution report. The private data never reaches the platform; correctness of the private
 * computation is not assessed and every outcome says so.
 */
export const TENANT_POLICY_V1: ProfileVersionDocument = {
  type: "fedora.profile-version",
  schemaVersion: "2.0",
  profileId: "tenant-policy-v1",
  version: "1.0.0",
  categoryIds: ["enterprise.private"],
  description:
    "Checks a customer gateway's redacted report: signed by the agreed gateway key, under the agreed gateway " +
    "policy and connector, aggregate-only, with no group below the agreed privacy threshold. The private " +
    "computation itself is attested by the gateway, not recomputed.",
  assuranceModes: ["a0-integrity"],
  maxRisk: "supervised",
  supportedRuntimes: ["private"],
  schemas: {
    input: schemaRefOf(GATEWAY_SCHEMAS.input),
    acceptance: schemaRefOf(GATEWAY_SCHEMAS.acceptance),
    output: schemaRefOf(GATEWAY_SCHEMAS.output),
    evidence: schemaRefOf(GATEWAY_SCHEMAS.evidence),
    subjectOutcome: schemaRefOf(GATEWAY_SCHEMAS.subjectOutcome),
  },
  requiredArtifacts: ["report.json", "receipt.json"],
  allowedOperations: ["gateway_aggregate"],
  qualification: {
    goldSetHash: "sha256:7ad4614a30e98e0265ccf3564fb70b6bdb80d61ffd44616a19d602bee0c4ed7e",
    minCases: 10,
    minRepeats: 2,
  },
  implementation: {
    package: "@fedora/category-enterprise-private",
    codeHash: "sha256:826518a00ecd201aee4b68bfe1f1322c9f6c2893dd885b05d6f2a8207c82c29c",
  },
};
