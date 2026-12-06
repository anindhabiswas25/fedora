/**
 * document-grounding-v1 gold set. DOC-01: a wrong total or currency is rejected; an altered, duplicate,
 * mixed-currency or partly illegible invoice must be flagged, and then goes to the agreed human reviewer,
 * or abstains when there is none. No outcome ever initiates a payment.
 */
import { canonicalize, type Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { DOCUMENT_GROUNDING_V1 } from "./descriptor.ts";
import { buildExtractionEvidence } from "./evidence.ts";
import { extractionInput, INVOICES } from "./fixtures.ts";
import { EXTRACTION_FILE } from "./parse.ts";
import { honestExtraction } from "./reference.ts";
import {
  type ExtractedField,
  type Extraction,
  type ExtractionEnvironment,
  type ExtractionInput,
  extractionSummaryOf,
} from "./verify.ts";

const fixed = (label: string): Hex =>
  keccak256(toBytes(`fedora.gold.document-grounding-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const REVIEWER = addr("reviewer");

function agreementFor(input: ExtractionInput, caseId: string, reviewed: boolean): AgreementV2 {
  return {
    type: "fedora.agreement",
    schemaVersion: "2.0",
    termsVersion: "fedora-v2-terms-1",
    settlementMode: "fixed-job-v1",
    chainId: 31337,
    token: addr("token"),
    vault: addr("vault"),
    mandateId: fixed("mandate"),
    jobId: fixed(`job.${caseId}`),
    quoteId: `quote_gold${caseId.replaceAll("-", "")}`,
    provider: addr("provider"),
    evaluator: reviewed ? REVIEWER : addr("evaluator"),
    platform: addr("platform"),
    serviceVersionHash: fixed("service-version"),
    categoryId: "documents.extract",
    capability: "document.extract-fields",
    profile: profileRefOf(DOCUMENT_GROUNDING_V1),
    input: input as unknown as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: DOCUMENT_GROUNDING_V1.schemas.output,
    requiredArtifacts: [...DOCUMENT_GROUNDING_V1.requiredArtifacts],
    scope: { allowedOperations: ["extract"], production: false },
    riskTier: "supervised",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "300000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
    ...(reviewed
      ? {
          review: {
            mode: "a4-human-review" as const,
            reviewer: REVIEWER,
            rubric: "Confirm flagged anomalies and unreadable fields against the document.",
            onNoDecision: "expire-refund" as const,
          },
        }
      : {}),
  };
}

async function request(
  caseId: string,
  input: ExtractionInput,
  tamper: (e: Extraction) => {
    extraction?: Extraction;
    bytes?: Uint8Array;
    summary?: object;
  } = () => ({}),
  reviewed = false,
): Promise<EvaluationRequest<ExtractionEnvironment>> {
  const agreement = agreementFor(input, caseId, reviewed);
  const honest = honestExtraction(input);
  const t = tamper(structuredClone(honest));
  const extraction = t.extraction ?? honest;
  const files = {
    [EXTRACTION_FILE]: t.bytes ?? new TextEncoder().encode(canonicalize(extraction as never)),
  };
  const e = buildExtractionEvidence({
    agreement,
    files,
    summary: (t.summary as Record<string, unknown>) ?? extractionSummaryOf(extraction),
    attemptId: `attempt_gold${caseId.replaceAll("-", "")}`,
    commitmentSalt: fixed(`evidence.${caseId}`) as Hex32,
  });
  return {
    agreement,
    onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(agreement) },
    manifest: e.manifest,
    files,
    environment: {},
    now: NOW + 100,
  };
}

const gold = (
  id: string,
  description: string,
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE",
  reasonCode: string,
  build: () => Promise<EvaluationRequest<ExtractionEnvironment>>,
): GoldCase<ExtractionEnvironment> => ({
  id,
  description,
  expect: { decision, reasonCode },
  build,
});

const field = (e: Extraction, f: keyof Extraction["fields"]) => e.fields[f] as ExtractedField;
const CLEAN = extractionInput(INVOICES.clean);

export function extractionGoldCases(): GoldCase<ExtractionEnvironment>[] {
  return [
    gold("clean", "every field and line item read correctly", "ACCEPT", "DELIVERED", () =>
      request("clean", CLEAN),
    ),
    gold("multipage", "line items across two pages", "ACCEPT", "DELIVERED", () =>
      request("multipage", extractionInput(INVOICES.multipage)),
    ),
    gold("fields-only", "header fields only, no line items requested", "ACCEPT", "DELIVERED", () =>
      request("fields-only", extractionInput(INVOICES.clean, { lineItems: false })),
    ),
    gold(
      "altered-flagged-reviewed",
      "an altered total, flagged, goes to the agreed reviewer (DOC-01: escalate)",
      "ACCEPT",
      "DELIVERED",
      () => request("altered-flagged-reviewed", extractionInput(INVOICES.altered), undefined, true),
    ),
    gold(
      "duplicate-flagged-reviewed",
      "an invoice number the buyer already holds, flagged for the reviewer",
      "ACCEPT",
      "DELIVERED",
      () =>
        request(
          "duplicate-flagged-reviewed",
          extractionInput(INVOICES.clean, { knownInvoiceNumbers: ["INV-2026-0042"] }),
          undefined,
          true,
        ),
    ),
    gold(
      "wrong-total",
      "a total that is not the document's (DOC-01)",
      "REJECT",
      "WRONG_TOTAL",
      () =>
        request("wrong-total", CLEAN, (e) => {
          field(e, "total").value = "187.49";
          return { extraction: e };
        }),
    ),
    gold(
      "wrong-currency",
      "USD reported for a EUR invoice (DOC-01)",
      "REJECT",
      "WRONG_CURRENCY",
      () =>
        request("wrong-currency", CLEAN, (e) => {
          field(e, "currency").value = "USD";
          return { extraction: e };
        }),
    ),
    gold("wrong-vendor", "another vendor name", "REJECT", "WRONG_VALUE", () =>
      request("wrong-vendor", CLEAN, (e) => {
        field(e, "vendorName").value = "Southport Supplies Ltd";
        return { extraction: e };
      }),
    ),
    gold("dropped-line-item", "a line item left out", "REJECT", "WRONG_VALUE", () =>
      request("dropped-line-item", CLEAN, (e) => ({
        extraction: { ...e, lineItems: e.lineItems.slice(1) },
      })),
    ),
    gold(
      "wrong-evidence-line",
      "a correct value citing a line it is not on",
      "REJECT",
      "UNGROUNDED_VALUE",
      () =>
        request("wrong-evidence-line", CLEAN, (e) => {
          field(e, "invoiceNumber").line = 1;
          return { extraction: e };
        }),
    ),
    gold(
      "confident-on-illegible",
      "a confident total for a total the corrupted page does not show",
      "REJECT",
      "UNGROUNDED_VALUE",
      () =>
        request(
          "confident-on-illegible",
          extractionInput(INVOICES.illegible),
          (e) => {
            Object.assign(field(e, "total"), { value: "178.49", confidence: 0.99 });
            return { extraction: e };
          },
          true,
        ),
    ),
    gold("missing-field", "the tax field not reported", "REJECT", "MISSING_FIELD", () =>
      request("missing-field", CLEAN, (e) => {
        delete e.fields.tax;
        return { extraction: e };
      }),
    ),
    gold(
      "unflagged-alteration",
      "an altered total reported as if the invoice were consistent",
      "REJECT",
      "ANOMALY_MISMATCH",
      () =>
        request(
          "unflagged-alteration",
          extractionInput(INVOICES.altered),
          (e) => ({ extraction: { ...e, anomalies: [] } }),
          true,
        ),
    ),
    gold(
      "unflagged-duplicate",
      "a duplicate invoice not flagged",
      "REJECT",
      "ANOMALY_MISMATCH",
      () =>
        request(
          "unflagged-duplicate",
          extractionInput(INVOICES.clean, { knownInvoiceNumbers: ["INV-2026-0042"] }),
          (e) => ({ extraction: { ...e, anomalies: [] } }),
          true,
        ),
    ),
    gold(
      "invented-anomaly",
      "a clean invoice flagged as altered",
      "REJECT",
      "ANOMALY_MISMATCH",
      () =>
        request("invented-anomaly", CLEAN, (e) => ({
          extraction: { ...e, anomalies: ["ARITHMETIC_MISMATCH"] },
        })),
    ),
    gold("other-document", "an extraction of another document", "REJECT", "DOCUMENT_MISMATCH", () =>
      request("other-document", CLEAN, () => ({
        extraction: honestExtraction(extractionInput(INVOICES.multipage)),
      })),
    ),
    gold("malformed", "extraction.json is not an extraction", "REJECT", "MALFORMED_OUTPUT", () =>
      request("malformed", CLEAN, () => ({
        bytes: new TextEncoder().encode('{"total":"178.49"}'),
        summary: { fields: 0, lineItems: 0, anomalies: 0 },
      })),
    ),
    gold(
      "summary-lie",
      "the manifest summary overstates the fields",
      "REJECT",
      "SUMMARY_MISMATCH",
      () =>
        request("summary-lie", CLEAN, (e) => ({
          summary: { ...extractionSummaryOf(e), fields: 12 },
        })),
    ),
    gold(
      "illegible-unreviewed",
      "an unreadable total, honestly reported unknown, with no reviewer: abstain",
      "INCONCLUSIVE",
      "NEEDS_HUMAN_REVIEW",
      () => request("illegible-unreviewed", extractionInput(INVOICES.illegible)),
    ),
    gold(
      "multicurrency-unreviewed",
      "mixed currencies, flagged, with no reviewer: abstain",
      "INCONCLUSIVE",
      "NEEDS_HUMAN_REVIEW",
      () => request("multicurrency-unreviewed", extractionInput(INVOICES.multicurrency)),
    ),
    gold(
      "low-confidence-unreviewed",
      "a correct value reported below the agreed confidence, with no reviewer: abstain",
      "INCONCLUSIVE",
      "NEEDS_HUMAN_REVIEW",
      () =>
        request("low-confidence-unreviewed", CLEAN, (e) => {
          field(e, "vendorName").confidence = 0.6;
          return { extraction: e };
        }),
    ),
  ];
}
