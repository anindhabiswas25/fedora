import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { API_REPLAY_V1 } from "./descriptor.ts";
import { apiReplayGoldCases } from "./gold.ts";
import { API_REPLAY_SCHEMAS } from "./schemas.ts";
import { type ApiReplayEnvironment, verifyApiReplay } from "./verify.ts";

export { API_REPLAY_V1 } from "./descriptor.ts";
export { buildEvidenceV2, withFile } from "./evidence.ts";
export { API_REPLAY_SCHEMAS } from "./schemas.ts";
export type { ApiReplayEnvironment, ApiReplayInput, TargetAccess } from "./verify.ts";

/** The api-replay-v1 profile plugin (category software.api). */
export const apiReplayPlugin: ProfilePlugin<ApiReplayEnvironment> = {
  descriptor: API_REPLAY_V1,
  schemas: API_REPLAY_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyApiReplay,
  goldCases: apiReplayGoldCases,
};

/** Files whose sha256 make up implementation.codeHash: the verifier and its schemas. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
