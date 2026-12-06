/**
 * data-provenance-v1 verification, after the generic core (integrity, scope, required artifacts). Offline:
 * the evaluator contacts no source, so a source (possibly run by the buyer) cannot change a verdict after
 * delivery.
 *
 *   dr.dataset     dataset.json is well-formed, within the limit                  → REJECT MALFORMED_OUTPUT
 *   dr.license     every record comes from a source the agreement licensed (D-03) → REJECT UNLICENSED_SOURCE
 *   dr.freshness   every record updated within maxAgeSeconds of the deadline (D-03) → REJECT STALE_DATA
 *   dr.query       required fields, filter, no duplicates, within the limit       → REJECT QUERY_MISMATCH
 *   dr.hashes      each recordHash matches the record as delivered                 → REJECT PROVENANCE_MISMATCH
 *   dr.signatures  EVERY record is signed by its source's key from the agreement   → REJECT PROVENANCE_MISMATCH
 *   dr.summary     the manifest summary and outputHash match                       → REJECT SUMMARY_MISMATCH
 *
 * The outcome establishes license, freshness and a source signature on every record, and says that
 * completeness and the accuracy of the source data are not assessed: no unsupported quality claim.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import { recoverMessageAddress } from "viem";
import {
  DATASET_FILE,
  type DeliveredRecord,
  freshFrom,
  type ProvenanceInput,
  recordHashOf,
} from "./provenance.ts";
import { PROVENANCE_SCHEMAS } from "./schemas.ts";

/** No host resources: provenance is checked from source signatures, offline. */
export type ProvenanceEnvironment = Record<string, never>;

const ORDER = [
  "MALFORMED_OUTPUT",
  "UNLICENSED_SOURCE",
  "STALE_DATA",
  "QUERY_MISMATCH",
  "PROVENANCE_MISMATCH",
  "SUMMARY_MISMATCH",
] as const;

export async function verifyProvenance(
  ctx: VerifyContext<ProvenanceEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as ProvenanceInput;
  const checks: CheckResult[] = [];
  const add = (id: string, ok: boolean, reasonCode: string, detail: string) =>
    checks.push({
      id,
      result: ok ? "PASS" : "FAIL",
      reasonCode: ok ? "OK" : reasonCode,
      evidenceRefs: [DATASET_FILE],
      ...(ok ? {} : { detail }),
    });

  const bytes = ctx.files.get(DATASET_FILE) as Uint8Array;
  let doc: { records: DeliveredRecord[] } | null = null;
  if (bytes.length <= 4_194_304) {
    try {
      doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      doc = null;
    }
  }
  const issues =
    doc === null ? ["not JSON or too large"] : payloadIssues(PROVENANCE_SCHEMAS.output, doc);
  add("dr.dataset", issues.length === 0, "MALFORMED_OUTPUT", issues.join("; "));
  if (issues.length > 0 || doc === null)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };
  const records = doc.records;

  const bySource = new Map(input.sources.map((s) => [s.sourceId, s]));
  const unlicensed = records.filter((r) => !bySource.has(r.sourceId));
  add(
    "dr.license",
    unlicensed.length === 0,
    "UNLICENSED_SOURCE",
    `${unlicensed.length} record(s) from sources not licensed in the agreement`,
  );

  const from = freshFrom(input, ctx.agreement.deliveryDeadline);
  const stale = records.filter((r) => r.updatedAt < from);
  add(
    "dr.freshness",
    stale.length === 0,
    "STALE_DATA",
    `${stale.length} record(s) updated before ${from}`,
  );

  const q = input.query;
  const keys = new Set<string>();
  let dup = 0;
  for (const r of records) {
    const k = `${r.sourceId}|${r.recordId}`;
    if (keys.has(k)) dup++;
    keys.add(k);
  }
  const missingFields = records.filter((r) => q.fields.some((f) => !(f in r.fields))).length;
  const offFilter = records.filter((r) =>
    Object.entries(q.filter ?? {}).some(([f, v]) => String(r.fields[f]) !== v),
  ).length;
  add(
    "dr.query",
    dup === 0 && missingFields === 0 && offFilter === 0 && records.length <= q.limit,
    "QUERY_MISMATCH",
    `${dup} duplicate(s), ${missingFields} missing required fields, ${offFilter} outside the filter, ${records.length}/${q.limit} records`,
  );

  const badHash = records.filter(
    (r) =>
      recordHashOf(r.sourceId, { id: r.recordId, updatedAt: r.updatedAt, fields: r.fields }) !==
      r.recordHash,
  );
  add(
    "dr.hashes",
    badHash.length === 0,
    "PROVENANCE_MISMATCH",
    `${badHash.length} recordHash value(s) do not match their records`,
  );

  // Every record, not a sample: a signature check is cheap and leaves nothing to grind against.
  let unsigned = 0;
  for (const r of records) {
    const key = bySource.get(r.sourceId)?.sourceKey;
    if (!key) continue; // already failed dr.license
    const signer = await recoverMessageAddress({
      message: r.recordHash,
      signature: r.signature as `0x${string}`,
    }).catch(() => null);
    if (signer?.toLowerCase() !== key.toLowerCase()) unsigned++;
  }
  add(
    "dr.signatures",
    unsigned === 0,
    "PROVENANCE_MISMATCH",
    `${unsigned} record(s) not signed by their source's key`,
  );

  const summary = {
    records: records.length,
    sources: new Set(records.map((r) => r.sourceId)).size,
  };
  add(
    "dr.summary",
    canonicalize(ctx.evidence.summary) === canonicalize(summary) &&
      ctx.evidence.outputHash === sha256Label(bytes),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );

  const failed = ORDER.find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };
  const counts: Record<string, number> = {};
  for (const r of records) counts[r.sourceId] = (counts[r.sourceId] ?? 0) + 1;
  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      records: records.length,
      bySource: counts,
      oldestUpdatedAt: records.length ? Math.min(...records.map((r) => r.updatedAt)) : null,
      established: ["license", "freshness", "source-signature-on-every-record"],
      notAssessed: ["completeness", "accuracy-of-source-data"],
    },
  };
}
