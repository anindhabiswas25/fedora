/**
 * human-review-v1 verification (content.generate), after the generic core. The automated checks cover only
 * what is objective; quality is the agreed human reviewer's decision (ADR-012), and without review terms
 * the profile never accepts.
 *
 *   cg.format    content.md is UTF-8 Markdown within 256 KiB; rights.json well formed → REJECT MALFORMED_OUTPUT
 *   cg.length    word count within minWords..maxWords                              → REJECT OUT_OF_SPEC
 *   cg.sections  every required heading is present                                 → REJECT MISSING_SECTION
 *   cg.terms     no forbidden term appears                                          → REJECT FORBIDDEN_CONTENT
 *   cg.rights    the declared license is the agreed one; the work is declared original → REJECT RIGHTS_MISMATCH
 *   cg.material  third-party material carries an allowed license                    → REJECT UNLICENSED_MATERIAL
 *   cg.summary   the manifest summary and outputHash match                          → REJECT SUMMARY_MISMATCH
 *   cg.review    the agreement names a human reviewer                               → INCONCLUSIVE HUMAN_REVIEW_REQUIRED
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import {
  CONTENT_FILE,
  type ContentBrief,
  contentSummaryOf,
  forbiddenFound,
  headingsOf,
  RIGHTS_FILE,
  type RightsStatement,
  THIRD_PARTY_LICENSES,
  wordsOf,
} from "./content.ts";
import { CONTENT_SCHEMAS } from "./schemas.ts";

export type ContentEnvironment = Record<string, never>;

/** C0 controls other than tab, line feed and carriage return. */
const isControl = (c: number) => c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d;

const ORDER = [
  "MALFORMED_OUTPUT",
  "OUT_OF_SPEC",
  "MISSING_SECTION",
  "FORBIDDEN_CONTENT",
  "RIGHTS_MISMATCH",
  "UNLICENSED_MATERIAL",
  "SUMMARY_MISMATCH",
] as const;

export async function verifyContent(
  ctx: VerifyContext<ContentEnvironment>,
): Promise<VerifyOutcome> {
  const brief = ctx.agreement.input as unknown as ContentBrief;
  const checks: CheckResult[] = [];
  const add = (
    id: string,
    ok: boolean,
    reasonCode: string,
    detail: string,
    refs = [CONTENT_FILE],
  ) =>
    checks.push({
      id,
      result: ok ? "PASS" : "FAIL",
      reasonCode: ok ? "OK" : reasonCode,
      evidenceRefs: refs,
      ...(ok ? {} : { detail: detail.slice(0, 1900) }),
    });

  const contentBytes = ctx.files.get(CONTENT_FILE) as Uint8Array;
  const rightsBytes = ctx.files.get(RIGHTS_FILE) as Uint8Array;
  let text: string | null = null;
  let rights: RightsStatement | null = null;
  const issues: string[] = [];
  if (contentBytes.length > 262_144) issues.push("content.md is larger than 256 KiB");
  else {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(contentBytes);
    } catch {
      issues.push("content.md is not UTF-8");
    }
  }
  if (text !== null && [...text].some((ch) => isControl(ch.codePointAt(0) ?? 0)))
    issues.push("content.md contains control characters");
  try {
    rights = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rightsBytes));
    issues.push(...payloadIssues(CONTENT_SCHEMAS.output, rights).map((i) => `rights.json${i}`));
  } catch {
    issues.push("rights.json is not JSON");
  }
  add("cg.format", issues.length === 0, "MALFORMED_OUTPUT", issues.join("; "), [
    CONTENT_FILE,
    RIGHTS_FILE,
  ]);
  if (issues.length > 0 || text === null || rights === null)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };

  const words = wordsOf(text);
  add(
    "cg.length",
    words >= brief.minWords && words <= brief.maxWords,
    "OUT_OF_SPEC",
    `${words} words; agreed ${brief.minWords}..${brief.maxWords}`,
  );
  const headings = headingsOf(text);
  const missing = brief.requiredHeadings.filter((h) => !headings.includes(h));
  add("cg.sections", missing.length === 0, "MISSING_SECTION", `missing: ${missing.join(", ")}`);
  const found = forbiddenFound(text, brief.forbiddenTerms);
  add("cg.terms", found.length === 0, "FORBIDDEN_CONTENT", `forbidden terms: ${found.join(", ")}`);
  add(
    "cg.rights",
    rights.license === brief.license && rights.originalWork === true,
    "RIGHTS_MISMATCH",
    `declared ${rights.license} (original: ${rights.originalWork}); agreed ${brief.license}`,
    [RIGHTS_FILE],
  );
  const unlicensed = rights.thirdPartyMaterial.filter(
    (m) => !(THIRD_PARTY_LICENSES as readonly string[]).includes(m.license),
  );
  add(
    "cg.material",
    unlicensed.length === 0,
    "UNLICENSED_MATERIAL",
    `material without an allowed license: ${unlicensed.map((m) => m.source).join(", ")}`,
    [RIGHTS_FILE],
  );
  add(
    "cg.summary",
    canonicalize(ctx.evidence.summary) === canonicalize(contentSummaryOf(text)) &&
      ctx.evidence.outputHash === sha256Label(contentBytes),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );
  checks.push({
    id: "cg.review",
    result: ctx.agreement.review ? "PASS" : "UNKNOWN",
    reasonCode: ctx.agreement.review ? "OK" : "HUMAN_REVIEW_REQUIRED",
    evidenceRefs: [CONTENT_FILE],
    ...(ctx.agreement.review
      ? {}
      : {
          detail: "quality is accepted only by the agreed human reviewer; the agreement names none",
        }),
  });

  const failed = ORDER.find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };
  if (!ctx.agreement.review)
    return { decision: "INCONCLUSIVE", reasonCode: "HUMAN_REVIEW_REQUIRED", checks };
  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      words,
      headings,
      license: brief.license,
      thirdPartyMaterial: rights.thirdPartyMaterial.length,
      established: [
        "format",
        "length",
        "required-sections",
        "no-forbidden-terms",
        "declared-rights",
      ],
      notAssessed: ["quality", "originality-beyond-the-declaration", "fitness-for-purpose"],
    },
  };
}
