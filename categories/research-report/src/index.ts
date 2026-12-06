import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { RESEARCH_SOURCE_V1 } from "./descriptor.ts";
import { researchGoldCases } from "./gold.ts";
import { RESEARCH_SCHEMAS } from "./schemas.ts";
import { type ResearchEnvironment, verifyResearch } from "./verify.ts";

export { CORPUS, HARBOR_QUESTION } from "./corpus.ts";
export { RESEARCH_SOURCE_V1 } from "./descriptor.ts";
export { buildResearchEvidence } from "./evidence.ts";
export { bundleFor, corpusTexts, referenceReport } from "./reference.ts";
export * from "./research.ts";
export { RESEARCH_SCHEMAS, SOURCE_LICENSES } from "./schemas.ts";
export type { ResearchEnvironment } from "./verify.ts";

/** The research-source-v1 profile plugin (category research.report). Offline; human review required. */
export const researchSourcePlugin: ProfilePlugin<ResearchEnvironment> = {
  descriptor: RESEARCH_SOURCE_V1,
  // The five declared payload schemas; sources.json's schema is checked by the verifier itself.
  schemas: {
    input: RESEARCH_SCHEMAS.input,
    acceptance: RESEARCH_SCHEMAS.acceptance,
    output: RESEARCH_SCHEMAS.output,
    evidence: RESEARCH_SCHEMAS.evidence,
    subjectOutcome: RESEARCH_SCHEMAS.subjectOutcome,
  } as unknown as ProfilePlugin["schemas"],
  verify: verifyResearch,
  goldCases: researchGoldCases,
};

/** Files whose sha256 make up implementation.codeHash: the verifier, the text rules and the schemas. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/research.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
