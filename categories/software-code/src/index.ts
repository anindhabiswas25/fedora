import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { CODE_TEST_V1 } from "./descriptor.ts";
import { codeGoldCases } from "./gold.ts";
import { CODE_SCHEMAS } from "./schemas.ts";
import { type CodeEnvironment, verifyCode } from "./verify.ts";

export { CODE_TEST_V1 } from "./descriptor.ts";
export { buildCodeEvidence, codeFiles, summaryOf } from "./evidence.ts";
export { codeInput } from "./gold.ts";
export * from "./harness.ts";
export * from "./repo.ts";
export { CODE_SCHEMAS } from "./schemas.ts";
export type { CodeEnvironment, SandboxRun } from "./verify.ts";
export { PATCH_FILE, REPORT_FILE } from "./verify.ts";

/** The code-test-v1 profile plugin (category software.code). Needs a host sandbox (ADR-011). */
export const codeTestPlugin: ProfilePlugin<CodeEnvironment> = {
  descriptor: CODE_TEST_V1,
  schemas: CODE_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyCode,
  goldCases: codeGoldCases,
};

/** Files whose sha256 make up implementation.codeHash: the verifier, the call stub and the schemas. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/harness.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
