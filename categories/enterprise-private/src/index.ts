import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { TENANT_POLICY_V1 } from "./descriptor.ts";
import { gatewayGoldCases } from "./gold.ts";
import { GATEWAY_SCHEMAS } from "./schemas.ts";
import { type GatewayEnvironment, verifyGateway } from "./verify.ts";

export { TENANT_POLICY_V1 } from "./descriptor.ts";
export * from "./gateway-report.ts";
export { PAYROLL_INPUT } from "./gold.ts";
export { aggregate, buildReport, SYNTHETIC_PAYROLL } from "./runtime.ts";
export { GATEWAY_SCHEMAS } from "./schemas.ts";
export type { GatewayEnvironment } from "./verify.ts";

/** The tenant-policy-v1 profile plugin (category enterprise.private). Offline: attestation checks only. */
export const tenantPolicyPlugin: ProfilePlugin<GatewayEnvironment> = {
  descriptor: TENANT_POLICY_V1,
  schemas: {
    input: GATEWAY_SCHEMAS.input,
    acceptance: GATEWAY_SCHEMAS.acceptance,
    output: GATEWAY_SCHEMAS.output,
    evidence: GATEWAY_SCHEMAS.evidence,
    subjectOutcome: GATEWAY_SCHEMAS.subjectOutcome,
  } as unknown as ProfilePlugin["schemas"],
  verify: verifyGateway,
  goldCases: gatewayGoldCases,
};

/** Files whose sha256 make up implementation.codeHash. */
export const IMPLEMENTATION_FILES = [
  "src/verify.ts",
  "src/gateway-report.ts",
  "src/schemas.ts",
].map((f) => new URL(`../${f}`, import.meta.url).pathname);
