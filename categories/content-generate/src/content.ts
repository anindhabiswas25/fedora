/**
 * human-review-v1 text rules (part of the codeHash): how words are counted, headings found and forbidden
 * terms matched in a Markdown deliverable.
 */
export const CONTENT_FILE = "content.md";
export const RIGHTS_FILE = "rights.json";

export const LICENSES = ["non-exclusive-commercial", "exclusive-assignment", "cc-by-4.0"] as const;
/** Licenses third-party material inside a deliverable may carry. */
export const THIRD_PARTY_LICENSES = ["cc0-1.0", "cc-by-4.0", "owned-by-buyer"] as const;

export interface ContentBrief {
  brief: string;
  format: "markdown";
  minWords: number;
  maxWords: number;
  requiredHeadings: string[];
  forbiddenTerms: string[];
  license: (typeof LICENSES)[number];
}

export interface RightsStatement {
  type: "fedora.content-rights";
  schemaVersion: "1.0";
  license: string;
  originalWork: boolean;
  thirdPartyMaterial: { source: string; license: string }[];
}

/** Words: maximal runs of letters or digits (apostrophes and hyphens inside a word are kept). */
export const wordsOf = (text: string) =>
  text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;

/** ATX headings (`#` to `###`), trimmed, in order. */
export const headingsOf = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(l)?.[1])
    .filter((h): h is string => h !== undefined);

/** Forbidden terms found as whole words, case-insensitive. */
export function forbiddenFound(text: string, terms: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return terms.filter((t) => {
    const esc = t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, "u").test(lower);
  });
}

export function contentSummaryOf(text: string) {
  return { words: wordsOf(text), headings: headingsOf(text).length };
}
