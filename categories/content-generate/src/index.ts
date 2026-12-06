import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { HUMAN_REVIEW_V1 } from "./descriptor.ts";
import { contentGoldCases } from "./gold.ts";
import { CONTENT_SCHEMAS } from "./schemas.ts";
import { type ContentEnvironment, verifyContent } from "./verify.ts";

export * from "./content.ts";
export { HUMAN_REVIEW_V1 } from "./descriptor.ts";
export { buildContentEvidence } from "./evidence.ts";
export { LAUNCH_BRIEF, LAUNCH_NOTE, LAUNCH_RIGHTS } from "./fixtures.ts";
export { CONTENT_SCHEMAS } from "./schemas.ts";
export type { ContentEnvironment } from "./verify.ts";

/** The human-review-v1 profile plugin (category content.generate). Offline; human review required. */
export const humanReviewPlugin: ProfilePlugin<ContentEnvironment> = {
  descriptor: HUMAN_REVIEW_V1,
  schemas: {
    input: CONTENT_SCHEMAS.input,
    acceptance: CONTENT_SCHEMAS.acceptance,
    output: CONTENT_SCHEMAS.output,
    evidence: CONTENT_SCHEMAS.evidence,
    subjectOutcome: CONTENT_SCHEMAS.subjectOutcome,
  } as unknown as ProfilePlugin["schemas"],
  verify: verifyContent,
  goldCases: contentGoldCases,
};

/** Files whose sha256 make up implementation.codeHash. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/content.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
