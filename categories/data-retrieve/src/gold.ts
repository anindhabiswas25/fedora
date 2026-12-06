/**
 * data-provenance-v1 gold set. D-03: a stale record or one from an unlicensed source is rejected;
 * fabricated or altered records are caught by hash or by refetching a sample from the source.
 */
import type { Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { DATA_PROVENANCE_V1 } from "./descriptor.ts";
import { buildProvenanceEvidence } from "./evidence.ts";
import {
  DATASET_FILE,
  type DeliveredRecord,
  type ProvenanceInput,
  recordHashOf,
  type SourceRecord,
} from "./provenance.ts";
import { datasetBytes, retrieve, summaryOf } from "./retrieve.ts";
import { inMemorySources, syntheticPrices } from "./sources.ts";
import type { ProvenanceEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.data-provenance-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const DEADLINE = NOW + 3600;
const SHOP = "https://prices.example.test";
const OPEN = "https://open-prices.example.test";

const shop = syntheticPrices(DEADLINE);
const open: SourceRecord[] = [
  {
    id: "o-100",
    updatedAt: DEADLINE - 50,
    fields: { sku: "LAMP-01", region: "eu", price: "19.49", currency: "EUR" },
  },
  {
    id: "o-101",
    updatedAt: DEADLINE - 70,
    fields: { sku: "MUG-06", region: "eu", price: "6.00", currency: "EUR" },
  },
];
const SOURCES = { [SHOP]: { price: shop }, [OPEN]: { price: open } };

export const EU_PRICES: ProvenanceInput = {
  sources: [{ sourceId: "acme-prices", baseUrl: SHOP, license: "owned" }],
  query: {
    recordType: "price",
    filter: { region: "eu" },
    fields: ["sku", "price", "currency"],
    maxAgeSeconds: 86_400,
    limit: 50,
  },
  sampleSize: 20,
};
const TWO_SOURCES: ProvenanceInput = {
  sources: [
    { sourceId: "acme-prices", baseUrl: SHOP, license: "synthetic" },
    {
      sourceId: "open-prices",
      baseUrl: OPEN,
      license: "cc-by-4.0",
      attribution: "Open Prices (synthetic)",
    },
  ],
  query: { recordType: "price", fields: ["sku", "price"], maxAgeSeconds: 86_400, limit: 50 },
  sampleSize: 3,
};

function agreementFor(input: ProvenanceInput, caseId: string): AgreementV2 {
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
    categoryId: "data.retrieve",
    capability: "data.retrieve",
    profile: profileRefOf(DATA_PROVENANCE_V1),
    input: input as unknown as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: DATA_PROVENANCE_V1.schemas.output,
    requiredArtifacts: [...DATA_PROVENANCE_V1.requiredArtifacts],
    scope: { allowedOperations: ["retrieve"], production: false },
    riskTier: "low",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "300000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: DEADLINE,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
  };
}

const listings = (input: ProvenanceInput) =>
  Object.fromEntries(
    input.sources.map((s) => [s.sourceId, (SOURCES as any)[s.baseUrl].price as SourceRecord[]]),
  );

type Tamper = (records: DeliveredRecord[]) => {
  records?: DeliveredRecord[];
  bytes?: Uint8Array;
  summary?: Record<string, unknown>;
  environment?: ProvenanceEnvironment;
};

function request(
  input: ProvenanceInput,
  caseId: string,
  tamper: Tamper = () => ({}),
): EvaluationRequest<ProvenanceEnvironment> {
  const agreement = agreementFor(input, caseId);
  const honest = retrieve(input, listings(input), DEADLINE).records;
  const t = tamper(structuredClone(honest));
  const records = t.records ?? honest;
  const files = {
    [DATASET_FILE]:
      t.bytes ?? datasetBytes({ type: "fedora.retrieved-dataset", schemaVersion: "1.0", records }),
  };
  const e = buildProvenanceEvidence({
    agreement,
    files,
    summary: t.summary ?? summaryOf(records),
    attemptId: `attempt_gold${caseId.replaceAll("-", "")}`,
    commitmentSalt: fixed(`evidence.${caseId}`) as Hex32,
  });
  return {
    agreement,
    onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(agreement) },
    manifest: e.manifest,
    files,
    environment: t.environment ?? { sources: inMemorySources(SOURCES) },
    now: NOW + 100,
  };
}

/** A record re-hashed after a change, so only the source can tell. */
const rehash = (r: DeliveredRecord): DeliveredRecord => ({
  ...r,
  recordHash: recordHashOf(r.sourceId, {
    id: r.recordId,
    updatedAt: r.updatedAt,
    fields: r.fields,
  }),
});
const staleShopRecord = (() => {
  const r = shop.find((x) => x.id === "p-004") as SourceRecord;
  return rehash({
    sourceId: "acme-prices",
    recordId: r.id,
    updatedAt: r.updatedAt,
    fields: r.fields,
    recordHash: "",
  });
})();

const gold = (
  id: string,
  description: string,
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE",
  reasonCode: string,
  build: () => EvaluationRequest<ProvenanceEnvironment>,
): GoldCase<ProvenanceEnvironment> => ({
  id,
  description,
  expect: { decision, reasonCode },
  build,
});

export function provenanceGoldCases(): GoldCase<ProvenanceEnvironment>[] {
  return [
    gold(
      "honest-eu",
      "fresh EU prices from an owned source; the stale one left out",
      "ACCEPT",
      "DELIVERED",
      () => request(EU_PRICES, "honest-eu"),
    ),
    gold("honest-two-sources", "two licensed sources, sample of three", "ACCEPT", "DELIVERED", () =>
      request(TWO_SOURCES, "honest-two-sources"),
    ),
    gold(
      "honest-nothing-fresh",
      "no record is fresh enough: an empty dataset is correct",
      "ACCEPT",
      "DELIVERED",
      () =>
        request(
          { ...EU_PRICES, query: { ...EU_PRICES.query, maxAgeSeconds: 60 } },
          "honest-nothing-fresh",
        ),
    ),
    gold("stale-record", "a record older than maxAgeSeconds (D-03)", "REJECT", "STALE_DATA", () =>
      request(EU_PRICES, "stale-record", (rs) => ({ records: [...rs, staleShopRecord] })),
    ),
    gold(
      "unlicensed-source",
      "a record from a source the agreement did not license (D-03)",
      "REJECT",
      "UNLICENSED_SOURCE",
      () =>
        request(EU_PRICES, "unlicensed-source", (rs) => ({
          records: [...rs, rehash({ ...(rs[0] as DeliveredRecord), sourceId: "scraped-shop" })],
        })),
    ),
    gold(
      "fabricated-price",
      "a price changed and re-hashed; the source disagrees",
      "REJECT",
      "PROVENANCE_MISMATCH",
      () =>
        request(EU_PRICES, "fabricated-price", (rs) => ({
          records: rs.map((r, i) =>
            i === 0 ? rehash({ ...r, fields: { ...r.fields, price: "9.99" } }) : r,
          ),
        })),
    ),
    gold(
      "not-at-source",
      "an invented record with a consistent hash",
      "REJECT",
      "PROVENANCE_MISMATCH",
      () =>
        request(EU_PRICES, "not-at-source", (rs) => ({
          records: [...rs, rehash({ ...(rs[0] as DeliveredRecord), recordId: "p-999" })],
        })),
    ),
    gold(
      "bad-hash",
      "a recordHash that does not match its record",
      "REJECT",
      "PROVENANCE_MISMATCH",
      () =>
        request(EU_PRICES, "bad-hash", (rs) => ({
          records: rs.map((r, i) =>
            i === 0 ? { ...r, fields: { ...r.fields, price: "1.00" } } : r,
          ),
        })),
    ),
    gold("off-filter", "a US record in an EU request", "REJECT", "QUERY_MISMATCH", () =>
      request(EU_PRICES, "off-filter", (rs) => {
        const r = shop.find((x) => x.id === "p-003") as SourceRecord;
        return {
          records: [
            ...rs,
            rehash({
              sourceId: "acme-prices",
              recordId: r.id,
              updatedAt: r.updatedAt,
              fields: r.fields,
              recordHash: "",
            }),
          ],
        };
      }),
    ),
    gold("duplicate", "the same record twice", "REJECT", "QUERY_MISMATCH", () =>
      request(EU_PRICES, "duplicate", (rs) => ({ records: [...rs, rs[0] as DeliveredRecord] })),
    ),
    gold("over-limit", "more records than the limit", "REJECT", "QUERY_MISMATCH", () =>
      request({ ...EU_PRICES, query: { ...EU_PRICES.query, limit: 2 } }, "over-limit", () => ({
        records: retrieve(EU_PRICES, listings(EU_PRICES), DEADLINE).records,
      })),
    ),
    gold("malformed-dataset", "dataset.json is not a dataset", "REJECT", "MALFORMED_OUTPUT", () =>
      request(EU_PRICES, "malformed-dataset", () => ({
        bytes: new TextEncoder().encode('{"rows":[]}'),
      })),
    ),
    gold(
      "summary-lie",
      "the manifest summary overstates the records",
      "REJECT",
      "SUMMARY_MISMATCH",
      () =>
        request(EU_PRICES, "summary-lie", (rs) => ({
          summary: { records: rs.length + 5, sources: 1 },
        })),
    ),
    gold(
      "source-unreachable",
      "the source cannot be reached to check the sample",
      "INCONCLUSIVE",
      "SOURCE_UNAVAILABLE",
      () =>
        request(EU_PRICES, "source-unreachable", () => ({
          environment: { sources: inMemorySources(SOURCES, [SHOP]) },
        })),
    ),
    gold(
      "source-changed",
      "the source updated a record after delivery",
      "INCONCLUSIVE",
      "SOURCE_CHANGED",
      () =>
        request(EU_PRICES, "source-changed", (rs) => {
          const newer = structuredClone(SOURCES);
          const r = newer[SHOP].price.find((x) => x.id === rs[0]?.recordId) as SourceRecord;
          r.updatedAt += 10;
          r.fields = { ...r.fields, price: "21.00" };
          return { environment: { sources: inMemorySources(newer) } };
        }),
    ),
  ];
}
