/**
 * research-source-v1 verification, after the generic core (integrity, scope, required artifacts). Offline:
 * the evaluator fetches nothing; the provider delivers the texts it cites and each must hash to the sha256
 * the buyer approved, so a source cannot be edited to fit a quotation.
 *
 *   rr.report        report.json and sources.json well formed, within maxClaims  → REJECT MALFORMED_OUTPUT
 *   rr.question      the report answers the agreed question                     → REJECT QUESTION_MISMATCH
 *   rr.sources       every citation names an approved source                    → REJECT UNAPPROVED_SOURCE
 *   rr.integrity     every delivered text hashes to its approved sha256         → REJECT SOURCE_ALTERED
 *   rr.dates         every cited source was published inside the date range     → REJECT SOURCE_OUT_OF_RANGE
 *   rr.citations     every excerpt appears verbatim in the cited paragraph (R-01) → REJECT UNSUPPORTED_CITATION
 *   rr.material      every material claim has at least one citation              → REJECT UNSUPPORTED_CLAIM
 *   rr.coverage      every coverage item is addressed or declared unresolved     → REJECT INCOMPLETE_COVERAGE
 *   rr.summary       the manifest summary and outputHash match                   → REJECT SUMMARY_MISMATCH
 *   rr.availability  every cited source's text was delivered (R-01)             → INCONCLUSIVE SOURCE_UNAVAILABLE
 *   rr.review        the agreement names a human reviewer (H-01)                 → INCONCLUSIVE HUMAN_REVIEW_REQUIRED
 *
 * These checks establish grounding, not truth: whether an excerpt supports its claim and whether the
 * conclusions are sound is left to the human reviewer, who is the evaluator of record (ADR-012). Without
 * review terms this profile never accepts, so an unreviewed report cannot settle.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  type CheckResult,
  payloadIssues,
  type VerifyContext,
  type VerifyOutcome,
} from "@fedora/plugin-sdk";
import {
  excerptInParagraph,
  REPORT_FILE,
  type ResearchInput,
  type ResearchReport,
  SOURCES_FILE,
  type SourceBundle,
  sourceHashOf,
  summaryOf,
} from "./research.ts";
import { RESEARCH_SCHEMAS } from "./schemas.ts";

/** No host resources: sources are checked from the delivered texts against approved hashes. */
export type ResearchEnvironment = Record<string, never>;

const REJECTS = [
  "MALFORMED_OUTPUT",
  "QUESTION_MISMATCH",
  "UNAPPROVED_SOURCE",
  "SOURCE_ALTERED",
  "SOURCE_OUT_OF_RANGE",
  "UNSUPPORTED_CITATION",
  "UNSUPPORTED_CLAIM",
  "INCOMPLETE_COVERAGE",
  "SUMMARY_MISMATCH",
] as const;
const UNKNOWNS = ["SOURCE_UNAVAILABLE", "HUMAN_REVIEW_REQUIRED"] as const;

function parseJson(bytes: Uint8Array | undefined, max: number): unknown {
  if (!bytes || bytes.length > max) return null;
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

export async function verifyResearch(
  ctx: VerifyContext<ResearchEnvironment>,
): Promise<VerifyOutcome> {
  const input = ctx.agreement.input as unknown as ResearchInput;
  const checks: CheckResult[] = [];
  const add = (
    id: string,
    result: CheckResult["result"],
    reasonCode: string,
    detail: string,
    refs = [REPORT_FILE],
  ) =>
    checks.push({
      id,
      result,
      reasonCode: result === "PASS" ? "OK" : reasonCode,
      evidenceRefs: refs,
      ...(result === "PASS" ? {} : { detail: detail.slice(0, 1900) }),
    });
  const pass = (ok: boolean): CheckResult["result"] => (ok ? "PASS" : "FAIL");

  const reportBytes = ctx.files.get(REPORT_FILE);
  const report = parseJson(reportBytes, 1_048_576) as ResearchReport | null;
  const bundle = parseJson(ctx.files.get(SOURCES_FILE), 4_194_304) as SourceBundle | null;
  const issues = [
    ...(report === null
      ? ["report.json: not JSON or too large"]
      : payloadIssues(RESEARCH_SCHEMAS.output, report).map((i) => `report.json${i}`)),
    ...(bundle === null
      ? ["sources.json: not JSON or too large"]
      : payloadIssues(RESEARCH_SCHEMAS.sourceBundle, bundle).map((i) => `sources.json${i}`)),
  ];
  if (report && issues.length === 0 && report.claims.length > input.maxClaims)
    issues.push(`${report.claims.length} claims; maxClaims is ${input.maxClaims}`);
  if (bundle && issues.length === 0) {
    const ids = bundle.sources.map((s) => s.sourceId);
    if (new Set(ids).size !== ids.length) issues.push("sources.json lists a source twice");
  }
  add("rr.report", pass(issues.length === 0), "MALFORMED_OUTPUT", issues.join("; "), [
    REPORT_FILE,
    SOURCES_FILE,
  ]);
  if (issues.length > 0 || !report || !bundle)
    return { decision: "REJECT", reasonCode: "MALFORMED_OUTPUT", checks };

  add(
    "rr.question",
    pass(report.question === input.question),
    "QUESTION_MISMATCH",
    "the report answers a different question",
  );

  const approved = new Map(input.sources.map((s) => [s.sourceId, s]));
  const citations = report.claims.flatMap((c) => c.citations.map((x) => ({ claim: c, ...x })));
  const unapproved = [
    ...new Set(citations.filter((c) => !approved.has(c.sourceId)).map((c) => c.sourceId)),
  ];
  add(
    "rr.sources",
    pass(unapproved.length === 0),
    "UNAPPROVED_SOURCE",
    `cites sources the agreement did not approve: ${unapproved.join(", ")}`,
  );

  // Delivered texts: only approved ones are read, and each must be exactly the approved bytes.
  const texts = new Map<string, string>();
  const altered: string[] = [];
  for (const s of bundle.sources) {
    const a = approved.get(s.sourceId);
    if (!a) continue;
    if (sourceHashOf(s.text) === a.sha256) texts.set(s.sourceId, s.text);
    else altered.push(s.sourceId);
  }
  add(
    "rr.integrity",
    pass(altered.length === 0),
    "SOURCE_ALTERED",
    `delivered text differs from the approved hash: ${altered.join(", ")}`,
    [SOURCES_FILE],
  );

  const cited = [...new Set(citations.map((c) => c.sourceId))].filter((id) => approved.has(id));
  const outOfRange = cited.filter((id) => {
    const d = approved.get(id)?.publishedAt ?? "";
    return d < input.dateRange.from || d > input.dateRange.to;
  });
  add(
    "rr.dates",
    pass(outOfRange.length === 0),
    "SOURCE_OUT_OF_RANGE",
    `cited sources published outside ${input.dateRange.from}..${input.dateRange.to}: ${outOfRange.join(", ")}`,
  );

  // Verbatim excerpts: only checkable where the approved text is available.
  const unsupported = citations
    .filter((c) => texts.has(c.sourceId))
    .filter((c) => !excerptInParagraph(texts.get(c.sourceId) ?? "", c.paragraph, c.excerpt))
    .map((c) => `${c.claim.claimId}→${c.sourceId}¶${c.paragraph}`);
  add(
    "rr.citations",
    pass(unsupported.length === 0),
    "UNSUPPORTED_CITATION",
    `excerpt not found in the cited paragraph: ${unsupported.join(", ")}`,
    [REPORT_FILE, SOURCES_FILE],
  );

  const uncited = report.claims.filter((c) => c.material && c.citations.length === 0);
  add(
    "rr.material",
    pass(uncited.length === 0),
    "UNSUPPORTED_CLAIM",
    `material claims without a citation: ${uncited.map((c) => c.claimId).join(", ")}`,
  );

  const addressed = new Set(report.claims.flatMap((c) => c.coverage));
  const unresolved = new Set(report.unresolved.map((u) => u.coverage));
  const wanted = input.coverage.map((c) => c.id);
  const missing = wanted.filter((c) => !addressed.has(c) && !unresolved.has(c));
  const unknownIds = [...addressed, ...unresolved].filter((c) => !wanted.includes(c));
  add(
    "rr.coverage",
    pass(missing.length === 0 && unknownIds.length === 0),
    "INCOMPLETE_COVERAGE",
    `not addressed or declared unresolved: ${missing.join(", ")}; unknown items: ${unknownIds.join(", ")}`,
  );

  add(
    "rr.summary",
    pass(
      canonicalize(ctx.evidence.summary) === canonicalize(summaryOf(report)) &&
        ctx.evidence.outputHash === sha256Label(reportBytes as Uint8Array),
    ),
    "SUMMARY_MISMATCH",
    "the manifest summary or outputHash does not match",
  );

  const unavailable = cited.filter((id) => !texts.has(id) && !altered.includes(id));
  add(
    "rr.availability",
    unavailable.length === 0 ? "PASS" : "UNKNOWN",
    "SOURCE_UNAVAILABLE",
    `cited sources whose text was not delivered: ${unavailable.join(", ")}`,
    [SOURCES_FILE],
  );
  add(
    "rr.review",
    ctx.agreement.review ? "PASS" : "UNKNOWN",
    "HUMAN_REVIEW_REQUIRED",
    "this profile settles only on a human reviewer's decision; the agreement names none",
  );

  const failed = REJECTS.find((c) => checks.some((k) => k.result === "FAIL" && k.reasonCode === c));
  if (failed) return { decision: "REJECT", reasonCode: failed, checks };
  const unknown = UNKNOWNS.find((c) =>
    checks.some((k) => k.result === "UNKNOWN" && k.reasonCode === c),
  );
  if (unknown) return { decision: "INCONCLUSIVE", reasonCode: unknown, checks };

  return {
    decision: "ACCEPT",
    checks,
    subjectOutcome: {
      claims: report.claims.length,
      materialClaims: report.claims.filter((c) => c.material).length,
      citations: citations.length,
      sourcesCited: [...cited].sort(),
      coverageAddressed: wanted.filter((c) => addressed.has(c)),
      coverageUnresolved: wanted.filter((c) => !addressed.has(c) && unresolved.has(c)),
      conflictsDisclosed: report.conflicts.length,
      established: [
        "approved-sources",
        "source-integrity",
        "date-range",
        "verbatim-excerpts",
        "material-claims-cited",
        "coverage-addressed-or-unresolved",
      ],
      notAssessed: [
        "whether-excerpts-support-claims",
        "quality-of-conclusions",
        "completeness-beyond-agreed-sources",
      ],
    },
  };
}
