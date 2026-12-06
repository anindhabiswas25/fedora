/**
 * data-transform-v1 gold set: deliveries whose correct verdict is fixed in advance. The conformance kit
 * judges each one twice; `goldSetHash` in the descriptor commits to the ids and expectations.
 * D-01: honest-* are accepted. D-02: a missing or duplicated row is rejected.
 */
import { canonicalize, type Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { ALL_INVALID, CUSTOMERS, PRODUCTS } from "./datasets.ts";
import { DATA_TRANSFORM_V1 } from "./descriptor.ts";
import { buildDataTransformEvidence, filesOf } from "./evidence.ts";
import {
  MAPPING_FILE,
  OUTPUT_FILE,
  REPORT_FILE,
  runRecipe,
  type TransformInput,
  toCsv,
} from "./recipe.ts";
import type { DataTransformEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.data-transform-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const utf8 = (s: string) => new TextEncoder().encode(s);

function agreementFor(input: TransformInput, caseId: string): AgreementV2 {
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
    evaluator: addr("evaluator"),
    platform: addr("platform"),
    serviceVersionHash: fixed("service-version"),
    categoryId: "data.transform",
    capability: "csv.normalize",
    profile: profileRefOf(DATA_TRANSFORM_V1),
    input: input as unknown as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: DATA_TRANSFORM_V1.schemas.output,
    requiredArtifacts: [...DATA_TRANSFORM_V1.requiredArtifacts],
    scope: { allowedOperations: ["transform"], production: false },
    riskTier: "low",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "500000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
  };
}

type Honest = ReturnType<typeof runRecipe>;
type Tamper = (h: Honest) => {
  files?: Record<string, Uint8Array>;
  summary?: Record<string, number>;
};

/** Builds the request for a delivery derived from the honest recomputation by `tamper`. */
function request(
  input: TransformInput,
  caseId: string,
  tamper: Tamper = () => ({}),
): EvaluationRequest<DataTransformEnvironment> {
  const agreement = agreementFor(input, caseId);
  const honest = runRecipe(input);
  const t = tamper(honest);
  const files = { ...filesOf(honest), ...(t.files ?? {}) };
  const summary = t.summary ?? {
    inputRows: honest.report.inputRows,
    outputRows: honest.report.outputRows,
    duplicates: honest.report.duplicates,
    invalid: honest.report.invalid,
  };
  const e = buildDataTransformEvidence({
    agreement,
    files,
    summary,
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

const csv = (h: Honest, rows: string[][]) => ({ [OUTPUT_FILE]: utf8(toCsv(h.header, rows)) });
const reportWith = (h: Honest, over: Partial<Honest["report"]>) => ({
  [REPORT_FILE]: utf8(canonicalize({ ...h.report, ...over })),
});

const gold = (
  id: string,
  description: string,
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE",
  reasonCode: string,
  build: () => EvaluationRequest<DataTransformEnvironment>,
): GoldCase<DataTransformEnvironment> => ({
  id,
  description,
  expect: { decision, reasonCode },
  build,
});

export function dataTransformGoldCases(): GoldCase<DataTransformEnvironment>[] {
  return [
    gold(
      "honest-customers",
      "normalize and deduplicate customers; invalid rows accounted for",
      "ACCEPT",
      "DELIVERED",
      () => request(CUSTOMERS, "honest-customers"),
    ),
    gold(
      "honest-products",
      "rounding, quoting and integer normalization",
      "ACCEPT",
      "DELIVERED",
      () => request(PRODUCTS, "honest-products"),
    ),
    gold(
      "honest-all-invalid",
      "every row invalid: a header-only output is correct",
      "ACCEPT",
      "DELIVERED",
      () => request(ALL_INVALID, "honest-all-invalid"),
    ),
    gold(
      "dropped-row",
      "a kept row is missing from the output (D-02)",
      "REJECT",
      "ROW_CONSERVATION",
      () =>
        request(CUSTOMERS, "dropped-row", (h) => {
          const rows = h.rows.slice(1);
          return { files: { ...csv(h, rows), ...reportWith(h, { outputRows: rows.length }) } };
        }),
    ),
    gold(
      "duplicated-row",
      "a duplicate is kept in the output (D-02)",
      "REJECT",
      "ROW_CONSERVATION",
      () =>
        request(CUSTOMERS, "duplicated-row", (h) => ({
          files: csv(h, [...h.rows, h.rows[0] as string[]]),
        })),
    ),
    gold("wrong-total", "the report states a wrong total", "REJECT", "TOTALS_MISMATCH", () =>
      request(CUSTOMERS, "wrong-total", (h) => ({
        files: reportWith(h, { totals: { balance: "999.99" } }),
      })),
    ),
    gold("altered-amount", "an amount in the output was changed", "REJECT", "TOTALS_MISMATCH", () =>
      request(CUSTOMERS, "altered-amount", (h) => ({
        files: csv(
          h,
          h.rows.map((r, i) => (i === 0 ? [...r.slice(0, 5), "1.00"] : r)),
        ),
      })),
    ),
    gold(
      "formula-injection",
      "a text cell is exported as a live spreadsheet formula",
      "REJECT",
      "FORMULA_INJECTION",
      () =>
        request(CUSTOMERS, "formula-injection", (h) => ({
          files: csv(
            h,
            h.rows.map((r) => r.map((v) => (v.startsWith("'=") ? v.slice(1) : v))),
          ),
        })),
    ),
    gold("wrong-date-format", "a date left in its source format", "REJECT", "OUTPUT_MISMATCH", () =>
      request(CUSTOMERS, "wrong-date-format", (h) => ({
        files: csv(
          h,
          h.rows.map((r) =>
            r[4] === "2026-02-15" ? [...r.slice(0, 4), "15.02.2026", ...r.slice(5)] : r,
          ),
        ),
      })),
    ),
    gold("reordered-rows", "rows not in input order", "REJECT", "OUTPUT_MISMATCH", () =>
      request(CUSTOMERS, "reordered-rows", (h) => ({ files: csv(h, [...h.rows].reverse()) })),
    ),
    gold(
      "wrong-mapping",
      "the mapping hides a duplicate as an invalid row",
      "REJECT",
      "MAPPING_MISMATCH",
      () =>
        request(CUSTOMERS, "wrong-mapping", (h) => ({
          files: {
            [MAPPING_FILE]: utf8(
              canonicalize({
                ...h.mapping,
                rows: h.mapping.rows.map((m) =>
                  m.status === "duplicate"
                    ? {
                        input: m.input,
                        output: null,
                        status: "invalid",
                        column: "email",
                        problem: "format",
                      }
                    : m,
                ),
              }),
            ),
          },
        })),
    ),
    gold("report-count-lie", "the report miscounts invalid rows", "REJECT", "REPORT_MISMATCH", () =>
      request(CUSTOMERS, "report-count-lie", (h) => ({
        files: reportWith(h, { invalid: h.report.invalid - 1 }),
      })),
    ),
    gold(
      "summary-lie",
      "the manifest summary claims more output rows",
      "REJECT",
      "SUMMARY_MISMATCH",
      () =>
        request(CUSTOMERS, "summary-lie", (h) => ({
          summary: {
            inputRows: h.report.inputRows,
            outputRows: h.report.outputRows + 1,
            duplicates: h.report.duplicates,
            invalid: h.report.invalid,
          },
        })),
    ),
    gold(
      "oversized-output",
      "an output far larger than the dataset is rejected unread",
      "REJECT",
      "ROW_CONSERVATION",
      () =>
        request(CUSTOMERS, "oversized-output", (h) => ({
          files: csv(h, [
            ...h.rows,
            ...Array.from({ length: 20_000 }, (_, i) => [
              String(900000 + i),
              "x@y.z",
              "x",
              "US",
              "2026-01-01",
              "",
            ]),
          ]),
        })),
    ),
    gold("malformed-report", "report.json is not a report", "REJECT", "MALFORMED_OUTPUT", () =>
      request(PRODUCTS, "malformed-report", () => ({
        files: { [REPORT_FILE]: utf8('{"rows":"all good"}') },
      })),
    ),
    gold(
      "unprocessable-input",
      "the recipe names a column the dataset lacks",
      "INCONCLUSIVE",
      "INPUT_UNPROCESSABLE",
      () => {
        const bad: TransformInput = {
          ...PRODUCTS,
          recipe: {
            ...PRODUCTS.recipe,
            columns: [
              ...PRODUCTS.recipe.columns,
              { name: "colour", source: "colour", type: "string", required: false },
            ],
          },
        };
        // The provider still delivered the products transformation; nobody can be judged on this input.
        const req = request(PRODUCTS, "unprocessable-input");
        const agreement = agreementFor(bad, "unprocessable-input");
        const e = buildDataTransformEvidence({
          agreement,
          files: req.files,
          summary: (req.manifest as { summary: Record<string, number> }).summary,
          attemptId: "attempt_goldunprocessableinput",
          commitmentSalt: fixed("evidence.unprocessable-input") as Hex32,
        });
        return {
          ...req,
          agreement,
          manifest: e.manifest,
          onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(agreement) },
        };
      },
    ),
  ];
}
