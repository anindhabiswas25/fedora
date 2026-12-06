/**
 * data-provenance-v1 rules shared by the verifier and the evidence builders: the record hash, the
 * freshness bound and the deterministic sample. Specification: README.md.
 */
import { canonicalize, sha256Label } from "@fedora/domain";

export const DATASET_FILE = "dataset.json";

export interface SourceRecord {
  id: string;
  updatedAt: number;
  fields: Record<string, string | number | boolean | null>;
}

export interface DeliveredRecord {
  sourceId: string;
  recordId: string;
  updatedAt: number;
  fields: Record<string, string | number | boolean | null>;
  recordHash: string;
}

export interface ProvenanceInput {
  sources: { sourceId: string; baseUrl: string; license: string; attribution?: string }[];
  query: {
    recordType: string;
    filter?: Record<string, string>;
    fields: string[];
    maxAgeSeconds: number;
    limit: number;
  };
  sampleSize: number;
}

/** sha256 of the canonical record as its source serves it, with the source's id. */
export const recordHashOf = (sourceId: string, r: SourceRecord) =>
  sha256Label(canonicalize({ sourceId, id: r.id, updatedAt: r.updatedAt, fields: r.fields }));

/** A record is fresh if updated at or after the delivery deadline minus maxAgeSeconds (both in the agreement). */
export const freshFrom = (input: ProvenanceInput, deliveryDeadline: number) =>
  deliveryDeadline - input.query.maxAgeSeconds;

/** The records the evaluator refetches: the first sampleSize by sha256(jobId ‖ recordHash). */
export function sampleOf(
  records: DeliveredRecord[],
  jobId: string,
  size: number,
): DeliveredRecord[] {
  return [...records]
    .map((r) => ({ r, k: sha256Label(`${jobId.toLowerCase()}|${r.recordHash}`) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    .slice(0, size)
    .map((x) => x.r);
}
