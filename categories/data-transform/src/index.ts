import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { DATA_TRANSFORM_V1 } from "./descriptor.ts";
import { dataTransformGoldCases } from "./gold.ts";
import { DATA_TRANSFORM_SCHEMAS } from "./schemas.ts";
import { type DataTransformEnvironment, verifyDataTransform } from "./verify.ts";

export { ALL_INVALID, CUSTOMERS, PRODUCTS } from "./datasets.ts";
export { DATA_TRANSFORM_V1 } from "./descriptor.ts";
export { buildDataTransformEvidence, filesOf } from "./evidence.ts";
export * from "./recipe.ts";
export { DATA_TRANSFORM_SCHEMAS } from "./schemas.ts";
export type { DataTransformEnvironment } from "./verify.ts";

/** The data-transform-v1 profile plugin (category data.transform). Needs no host resources. */
export const dataTransformPlugin: ProfilePlugin<DataTransformEnvironment> = {
  descriptor: DATA_TRANSFORM_V1,
  schemas: DATA_TRANSFORM_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyDataTransform,
  goldCases: dataTransformGoldCases,
};

/** Files whose sha256 make up implementation.codeHash: the verifier, the recipe and the schemas. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/recipe.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
