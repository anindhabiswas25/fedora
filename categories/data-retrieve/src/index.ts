import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { DATA_PROVENANCE_V1 } from "./descriptor.ts";
import { provenanceGoldCases } from "./gold.ts";
import { PROVENANCE_SCHEMAS } from "./schemas.ts";
import { type ProvenanceEnvironment, verifyProvenance } from "./verify.ts";

export { DATA_PROVENANCE_V1 } from "./descriptor.ts";
export { buildProvenanceEvidence } from "./evidence.ts";
export { EU_PRICES } from "./gold.ts";
export * from "./provenance.ts";
export { datasetBytes, retrieve, summaryOf } from "./retrieve.ts";
export { LICENSES, PROVENANCE_SCHEMAS } from "./schemas.ts";
export {
  inMemorySources,
  networkSources,
  startSyntheticSource,
  syntheticPrices,
} from "./sources.ts";
export type { ProvenanceEnvironment, SourceAccess } from "./verify.ts";

/** The data-provenance-v1 profile plugin (category data.retrieve). Needs host access to the sources. */
export const dataProvenancePlugin: ProfilePlugin<ProvenanceEnvironment> = {
  descriptor: DATA_PROVENANCE_V1,
  schemas: PROVENANCE_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyProvenance,
  goldCases: provenanceGoldCases,
};

/** Files whose sha256 make up implementation.codeHash. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/provenance.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
