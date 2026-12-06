import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { DOCUMENT_GROUNDING_V1 } from "./descriptor.ts";
import { extractionGoldCases } from "./gold.ts";
import { EXTRACTION_SCHEMAS } from "./schemas.ts";
import { type ExtractionEnvironment, verifyExtraction } from "./verify.ts";

export { DOCUMENT_GROUNDING_V1 } from "./descriptor.ts";
export { buildExtractionEvidence } from "./evidence.ts";
export {
  ALL_FIELDS,
  extractionInput,
  generatedInvoices,
  INVOICES,
  invoiceText,
} from "./fixtures.ts";
export * from "./parse.ts";
export { honestExtraction } from "./reference.ts";
export { EXTRACTION_SCHEMAS } from "./schemas.ts";
export {
  type ExtractedField,
  type Extraction,
  type ExtractionEnvironment,
  type ExtractionInput,
  extractionSummaryOf,
} from "./verify.ts";

/** The document-grounding-v1 profile plugin (category documents.extract). Offline. */
export const documentGroundingPlugin: ProfilePlugin<ExtractionEnvironment> = {
  descriptor: DOCUMENT_GROUNDING_V1,
  schemas: EXTRACTION_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyExtraction,
  goldCases: extractionGoldCases,
};

/** Files whose sha256 make up implementation.codeHash: the verifier, the parser and the schemas. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/parse.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
