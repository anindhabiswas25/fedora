/**
 * data-provenance-v1 verification, after the generic core (integrity, scope, required artifacts):
 *
 *   dr.dataset     dataset.json is well-formed, within the limit                → REJECT MALFORMED_OUTPUT
 *   dr.license     every record comes from a source the agreement licensed (D-03) → REJECT UNLICENSED_SOURCE
 *   dr.freshness   every record updated within maxAgeSeconds of the deadline (D-03) → REJECT STALE_DATA
 *   dr.query       required fields present, filter matched, no duplicates        → REJECT QUERY_MISMATCH
 *   dr.hashes      each recordHash matches the record as delivered               → REJECT PROVENANCE_MISMATCH
 *   dr.sample      a deterministic sample, refetched from the source, is identical → REJECT PROVENANCE_MISMATCH
 *                  (source unreachable → INCONCLUSIVE SOURCE_UNAVAILABLE; changed since → SOURCE_CHANGED)
 *   dr.summary     the manifest summary and outputHash match                     → REJECT SUMMARY_MISMATCH
 *
 * The outcome establishes license, freshness and the provenance of the sample, and says that completeness
 * and the accuracy of the source data are not assessed: no unsupported quality claim.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import {
  DATASET_FILE,
  type DeliveredRecord,
  freshFrom,
  type ProvenanceInput,
  recordHashOf,
  type SourceRecord,
  sampleOf,
} from "./provenance.ts";
import { PROVENANCE_SCHEMAS } from "./schemas.ts";

/** Host-provided access to the agreement's sources (approved HTTPS only on public chains). */
export interface SourceAccess {
  fetchRecord(
    baseUrl: string,
    recordType: string,
    recordId: string,
  ): Promise<SourceRecord | "NOT_FOUND" | "UNREACHABLE">;
}

export interface ProvenanceEnvironment {
  sources: SourceAccess;
}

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

  // Refetch the sample only if everything else holds: a rejection never depends on the network.
  const failedSoFar = checks.some((c) => c.result === "FAIL");
  const sample = sampleOf(records, ctx.agreement.jobId, input.sampleSize);
  if (!failedSoFar) {
    let unavailable = 0;
    let changed = 0;
    let mismatch = 0;
    // In parallel: at most sampleSize (≤ 20) bounded requests, well inside the evaluator's budget.
    const fetched = await Promise.all(
      sample.map((r) =>
        ctx.environment.sources.fetchRecord(
          (bySource.get(r.sourceId) as ProvenanceInput["sources"][number]).baseUrl,
          q.recordType,
          r.recordId,
        ),
      ),
    );
    sample.forEach((r, i) => {
      const got = fetched[i] as SourceRecord | "NOT_FOUND" | "UNREACHABLE";
      if (got === "UNREACHABLE") unavailable++;
      else if (got === "NOT_FOUND") mismatch++;
      else if (recordHashOf(r.sourceId, got) === r.recordHash) return;
      else if (got.updatedAt > r.updatedAt) changed++;
      else mismatch++;
    });
    if (mismatch === 0 && (unavailable > 0 || changed > 0)) {
      const code = unavailable > 0 ? "SOURCE_UNAVAILABLE" : "SOURCE_CHANGED";
      checks.push({
        id: "dr.sample",
        result: "UNKNOWN",
        reasonCode: code,
        evidenceRefs: [DATASET_FILE],
        detail: `${unavailable} unreachable, ${changed} changed at the source since delivery`,
      });
      return { decision: "INCONCLUSIVE", reasonCode: code, checks };
    }
    add(
      "dr.sample",
      mismatch === 0,
      "PROVENANCE_MISMATCH",
      `${mismatch} sampled record(s) differ from the source`,
    );
  }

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
      sampled: sample.length,
      established: ["license", "freshness", "provenance-of-sample"],
      notAssessed: ["completeness", "accuracy-of-source-data"],
    },
  };
}
