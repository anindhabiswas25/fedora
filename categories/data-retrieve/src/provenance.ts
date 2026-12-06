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
  /** EIP-191 signature by the source's key over the record's recordHash (as a UTF-8 string). */
  signature: string;
}

export interface DeliveredRecord {
  sourceId: string;
  recordId: string;
  updatedAt: number;
  fields: Record<string, string | number | boolean | null>;
  recordHash: string;
  signature: string;
}

export interface ProvenanceInput {
  sources: {
    sourceId: string;
    baseUrl: string;
    license: string;
    sourceKey: string;
    attribution?: string;
  }[];
  query: {
    recordType: string;
    filter?: Record<string, string>;
    fields: string[];
    maxAgeSeconds: number;
    limit: number;
  };
}

/** sha256 of the canonical record as its source serves it, with the source's id (the signature excluded). */
export const recordHashOf = (sourceId: string, r: Omit<SourceRecord, "signature">) =>
  sha256Label(canonicalize({ sourceId, id: r.id, updatedAt: r.updatedAt, fields: r.fields }));

/** A record is fresh if updated at or after the delivery deadline minus maxAgeSeconds (both in the agreement). */
export const freshFrom = (input: ProvenanceInput, deliveryDeadline: number) =>
  deliveryDeadline - input.query.maxAgeSeconds;
