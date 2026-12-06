import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { COMPUTE_REPLAY_V1 } from "./descriptor.ts";
import { computeGoldCases } from "./gold.ts";
import { COMPUTE_SCHEMAS } from "./schemas.ts";
import { type ComputeEnvironment, verifyCompute } from "./verify.ts";

export * from "./compute.ts";
export { SALES_BY_REGION, SALES_STATS, SENSOR_STATS } from "./datasets.ts";
export { COMPUTE_REPLAY_V1 } from "./descriptor.ts";
export { buildComputeEvidence, outputsOf, resultsBytes } from "./evidence.ts";
export { COMPUTE_SCHEMAS } from "./schemas.ts";
export type { ComputeEnvironment } from "./verify.ts";

/** The compute-replay-v1 profile plugin (category compute.batch). Needs no host resources. */
export const computeReplayPlugin: ProfilePlugin<ComputeEnvironment> = {
  descriptor: COMPUTE_REPLAY_V1,
  schemas: COMPUTE_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyCompute,
  goldCases: computeGoldCases,
};

/** Files whose sha256 make up implementation.codeHash. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/compute.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
