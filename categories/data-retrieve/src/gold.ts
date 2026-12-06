/**
 * data-provenance-v1 gold set. D-03: a stale record or one from an unlicensed source is rejected; a record
 * altered, invented or re-signed by anyone but its source fails the source-signature check.
 */
import type { Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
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
import { signRecords, syntheticPrices, type UnsignedRecord } from "./sources.ts";
import type { ProvenanceEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.data-provenance-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const DEADLINE = NOW + 3600;
const SHOP = "https://prices.example.test";
const OPEN = "https://open-prices.example.test";
const SHOP_KEY = fixed("key.acme-prices");
const OPEN_KEY = fixed("key.open-prices");
const OTHER_KEY = fixed("key.someone-else");
const keyAddr = (k: Hex) => privateKeyToAccount(k).address;

const shop = syntheticPrices(DEADLINE);
const open: UnsignedRecord[] = [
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
/** Signed listings by sourceId, computed once. */
let signed: Promise<Record<string, SourceRecord[]>> | null = null;
const listingsSigned = () =>
  (signed ??= (async () => ({
    "acme-prices": await signRecords("acme-prices", SHOP_KEY, shop),
    "open-prices": await signRecords("open-prices", OPEN_KEY, open),
  }))());

export const EU_PRICES: ProvenanceInput = {
  sources: [
    { sourceId: "acme-prices", baseUrl: SHOP, license: "owned", sourceKey: keyAddr(SHOP_KEY) },
  ],
  query: {
    recordType: "price",
    filter: { region: "eu" },
    fields: ["sku", "price", "currency"],
    maxAgeSeconds: 86_400,
    limit: 50,
  },
};
const TWO_SOURCES: ProvenanceInput = {
  sources: [
    { sourceId: "acme-prices", baseUrl: SHOP, license: "synthetic", sourceKey: keyAddr(SHOP_KEY) },
    {
      sourceId: "open-prices",
      baseUrl: OPEN,
      license: "cc-by-4.0",
      sourceKey: keyAddr(OPEN_KEY),
      attribution: "Open Prices (synthetic)",
    },
  ],
  query: { recordType: "price", fields: ["sku", "price"], maxAgeSeconds: 86_400, limit: 50 },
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

type Tamper = (
  records: DeliveredRecord[],
  all: Record<string, SourceRecord[]>,
) =>
  | Promise<{
      records?: DeliveredRecord[];
      bytes?: Uint8Array;
      summary?: Record<string, unknown>;
    }>
  | {
      records?: DeliveredRecord[];
      bytes?: Uint8Array;
      summary?: Record<string, unknown>;
    };

async function request(
  input: ProvenanceInput,
  caseId: string,
  tamper: Tamper = () => ({}),
): Promise<EvaluationRequest<ProvenanceEnvironment>> {
  const agreement = agreementFor(input, caseId);
  const all = await listingsSigned();
  const honest = retrieve(input, all, DEADLINE).records;
  const t = await tamper(structuredClone(honest), all);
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
    environment: {},
    now: NOW + 100,
  };
}

/** A record changed and re-hashed (its source signature no longer matches). */
const rehash = (r: DeliveredRecord): DeliveredRecord => ({
  ...r,
  recordHash: recordHashOf(r.sourceId, {
    id: r.recordId,
    updatedAt: r.updatedAt,
    fields: r.fields,
  }),
});
/** A record re-hashed and signed by `key`, which is not its source's. */
async function resign(r: DeliveredRecord, key: Hex): Promise<DeliveredRecord> {
  const h = rehash(r);
  return { ...h, signature: await privateKeyToAccount(key).signMessage({ message: h.recordHash }) };
}
const asDelivered = (sourceId: string, r: SourceRecord): DeliveredRecord => ({
  sourceId,
  recordId: r.id,
  updatedAt: r.updatedAt,
  fields: r.fields,
  recordHash: recordHashOf(sourceId, r),
  signature: r.signature,
});
const byId = (all: Record<string, SourceRecord[]>, id: string) =>
  asDelivered(
    "acme-prices",
    (all["acme-prices"] as SourceRecord[]).find((x) => x.id === id) as SourceRecord,
  );

const gold = (
  id: string,
  description: string,
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE",
  reasonCode: string,
  build: () => Promise<EvaluationRequest<ProvenanceEnvironment>>,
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
    gold(
      "honest-two-sources",
      "two licensed sources, each signing its own records",
      "ACCEPT",
      "DELIVERED",
      () => request(TWO_SOURCES, "honest-two-sources"),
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
    gold(
      "stale-record",
      "a genuine, signed record older than maxAgeSeconds (D-03)",
      "REJECT",
      "STALE_DATA",
      () =>
        request(EU_PRICES, "stale-record", (rs, all) => ({ records: [...rs, byId(all, "p-004")] })),
    ),
    gold(
      "unlicensed-source",
      "a signed record from a source the agreement did not license (D-03)",
      "REJECT",
      "UNLICENSED_SOURCE",
      () =>
        request(EU_PRICES, "unlicensed-source", async (rs) => ({
          records: [
            ...rs,
            await resign({ ...(rs[0] as DeliveredRecord), sourceId: "scraped-shop" }, OTHER_KEY),
          ],
        })),
    ),
    gold(
      "fabricated-price",
      "a price changed and re-hashed; the source never signed it",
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
      "an invented record signed by the provider's own key",
      "REJECT",
      "PROVENANCE_MISMATCH",
      () =>
        request(EU_PRICES, "not-at-source", async (rs) => ({
          records: [
            ...rs,
            await resign({ ...(rs[0] as DeliveredRecord), recordId: "p-999" }, OTHER_KEY),
          ],
        })),
    ),
    gold(
      "resigned-dataset",
      "every record re-signed by a key other than the source's",
      "REJECT",
      "PROVENANCE_MISMATCH",
      () =>
        request(EU_PRICES, "resigned-dataset", async (rs) => ({
          records: await Promise.all(rs.map((r) => resign(r, OTHER_KEY))),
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
    gold("off-filter", "a genuine US record in an EU request", "REJECT", "QUERY_MISMATCH", () =>
      request(EU_PRICES, "off-filter", (rs, all) => ({ records: [...rs, byId(all, "p-003")] })),
    ),
    gold("duplicate", "the same record twice", "REJECT", "QUERY_MISMATCH", () =>
      request(EU_PRICES, "duplicate", (rs) => ({ records: [...rs, rs[0] as DeliveredRecord] })),
    ),
    gold("over-limit", "more records than the limit", "REJECT", "QUERY_MISMATCH", () =>
      request(
        { ...EU_PRICES, query: { ...EU_PRICES.query, limit: 2 } },
        "over-limit",
        (_rs, all) => ({
          records: retrieve(EU_PRICES, all, DEADLINE).records,
        }),
      ),
    ),
    gold("malformed-dataset", "dataset.json is not a dataset", "REJECT", "MALFORMED_OUTPUT", () =>
      request(EU_PRICES, "malformed-dataset", () => ({
        bytes: new TextEncoder().encode('{"rows":[]}'),
      })),
    ),
    gold(
      "unsigned-record",
      "a record delivered without its source signature",
      "REJECT",
      "MALFORMED_OUTPUT",
      () =>
        request(EU_PRICES, "unsigned-record", (rs) => ({
          records: rs.map((r, i) => {
            if (i !== 0) return r;
            const { signature: _dropped, ...unsigned } = r;
            return unsigned as DeliveredRecord;
          }),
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
  ];
}
