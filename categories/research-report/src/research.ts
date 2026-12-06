/**
 * research-source-v1 text rules, shared by the verifier and the reference provider. They are part of the
 * profile's codeHash: changing how paragraphs are numbered or excerpts matched is a new profile version.
 */
import { sha256Label } from "@fedora/domain";

export const REPORT_FILE = "report.json";
export const SOURCES_FILE = "sources.json";

export interface ResearchSource {
  sourceId: string;
  title: string;
  publishedAt: string;
  license: string;
  sha256: string;
  url?: string;
}

export interface ResearchInput {
  question: string;
  sources: ResearchSource[];
  dateRange: { from: string; to: string };
  coverage: { id: string; text: string }[];
  maxClaims: number;
}

export interface Citation {
  sourceId: string;
  paragraph: number;
  excerpt: string;
}

export interface Claim {
  claimId: string;
  text: string;
  material: boolean;
  coverage: string[];
  citations: Citation[];
  confidence: "high" | "medium" | "low";
}

export interface ResearchReport {
  type: "fedora.research-report";
  schemaVersion: "1.0";
  question: string;
  summary: string;
  claims: Claim[];
  unresolved: { coverage: string; text: string }[];
  conflicts: { claimIds: string[]; note: string }[];
}

export interface SourceBundle {
  type: "fedora.source-bundle";
  schemaVersion: "1.0";
  sources: { sourceId: string; text: string }[];
}

/** Whitespace collapsed to single spaces, trimmed, Unicode NFC. Case and punctuation are kept. */
export const normalizeText = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").trim();

/** Paragraphs are separated by one or more blank lines; numbering starts at 1. */
export function paragraphsOf(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n+/)
    .map(normalizeText)
    .filter((p) => p.length > 0);
}

/** True when the excerpt appears verbatim (after normalization) in that paragraph. */
export function excerptInParagraph(text: string, paragraph: number, excerpt: string): boolean {
  const p = paragraphsOf(text)[paragraph - 1];
  return p?.includes(normalizeText(excerpt)) ?? false;
}

export const sourceHashOf = (text: string) => sha256Label(new TextEncoder().encode(text));

export function summaryOf(report: ResearchReport) {
  return {
    claims: report.claims.length,
    citations: report.claims.reduce((n, c) => n + c.citations.length, 0),
    sourcesCited: new Set(report.claims.flatMap((c) => c.citations.map((x) => x.sourceId))).size,
  };
}
