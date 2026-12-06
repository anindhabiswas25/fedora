/** An honest retrieval under data-provenance-v1 from signed source listings (gold cases and tests). */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type DeliveredRecord,
  freshFrom,
  type ProvenanceInput,
  recordHashOf,
  type SourceRecord,
} from "./provenance.ts";

/**
 * From each source's listing (in agreement order): records that are fresh, match the filter and carry
 * every required field, delivered exactly as served; at most `limit` in total.
 */
export function retrieve(
  input: ProvenanceInput,
  listings: Record<string, SourceRecord[]>,
  deliveryDeadline: number,
): { type: "fedora.retrieved-dataset"; schemaVersion: "1.0"; records: DeliveredRecord[] } {
  const from = freshFrom(input, deliveryDeadline);
  const out: DeliveredRecord[] = [];
  for (const s of input.sources) {
    for (const r of listings[s.sourceId] ?? []) {
      if (out.length >= input.query.limit) break;
      if (r.updatedAt < from) continue;
      if (Object.entries(input.query.filter ?? {}).some(([f, v]) => String(r.fields[f]) !== v))
        continue;
      if (input.query.fields.some((f) => !(f in r.fields))) continue;
      out.push({
        sourceId: s.sourceId,
        recordId: r.id,
        updatedAt: r.updatedAt,
        fields: r.fields,
        recordHash: recordHashOf(s.sourceId, r),
        signature: r.signature,
      });
    }
  }
  return { type: "fedora.retrieved-dataset", schemaVersion: "1.0", records: out };
}

export const datasetBytes = (d: unknown) => new TextEncoder().encode(canonicalize(d));
export const summaryOf = (records: DeliveredRecord[]) => ({
  records: records.length,
  sources: new Set(records.map((r) => r.sourceId)).size,
});
export { sha256Label };
