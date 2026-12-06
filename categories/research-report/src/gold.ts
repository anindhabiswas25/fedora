/**
 * research-source-v1 gold set. R-01: a citation whose excerpt is not in the cited paragraph, a source
 * outside the approved corpus or date range, or an edited source text is rejected; a cited source whose
 * text is missing abstains. H-01: without review terms the profile never accepts.
 */
import { canonicalize, type Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { HARBOR_QUESTION } from "./corpus.ts";
import { RESEARCH_SOURCE_V1 } from "./descriptor.ts";
import { buildResearchEvidence } from "./evidence.ts";
import { bundleFor, corpusTexts, referenceReport } from "./reference.ts";
import {
  type Citation,
  type Claim,
  REPORT_FILE,
  type ResearchInput,
  type ResearchReport,
  SOURCES_FILE,
  type SourceBundle,
  summaryOf,
} from "./research.ts";
import type { ResearchEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.research-source-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const REVIEWER = addr("reviewer");
const RUBRIC =
  "Accept only if each material claim is supported by its excerpt and conflicts are disclosed.";

function agreementFor(input: ResearchInput, caseId: string, reviewed: boolean): AgreementV2 {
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
    evaluator: reviewed ? REVIEWER : addr("evaluator"),
    platform: addr("platform"),
    serviceVersionHash: fixed("service-version"),
    categoryId: "research.report",
    capability: "research.report",
    profile: profileRefOf(RESEARCH_SOURCE_V1),
    input: input as unknown as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: RESEARCH_SOURCE_V1.schemas.output,
    requiredArtifacts: [...RESEARCH_SOURCE_V1.requiredArtifacts],
    scope: { allowedOperations: ["research"], production: false },
    riskTier: "supervised",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "400000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
    ...(reviewed
      ? {
          review: {
            mode: "a4-human-review" as const,
            reviewer: REVIEWER,
            rubric: RUBRIC,
            onNoDecision: "expire-refund" as const,
          },
        }
      : {}),
  };
}

interface Delivery {
  report?: ResearchReport;
  bundle?: SourceBundle;
  reportBytes?: Uint8Array;
  summary?: Record<string, unknown>;
}

async function request(
  caseId: string,
  tamper: (r: ResearchReport) => Delivery = () => ({}),
  opts: { input?: ResearchInput; reviewed?: boolean } = {},
): Promise<EvaluationRequest<ResearchEnvironment>> {
  const input = opts.input ?? HARBOR_QUESTION;
  const agreement = agreementFor(input, caseId, opts.reviewed ?? true);
  const honest = referenceReport(input);
  const t = tamper(structuredClone(honest));
  const report = t.report ?? honest;
  const bundle = t.bundle ?? bundleFor(report);
  const enc = (v: unknown) => new TextEncoder().encode(canonicalize(v as never));
  const files = {
    [REPORT_FILE]: t.reportBytes ?? enc(report),
    [SOURCES_FILE]: enc(bundle),
  };
  const e = buildResearchEvidence({
    agreement,
    files,
    summary: t.summary ?? summaryOf(report),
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

const gold = (
  id: string,
  description: string,
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE",
  reasonCode: string,
  build: () => Promise<EvaluationRequest<ResearchEnvironment>>,
): GoldCase<ResearchEnvironment> => ({ id, description, expect: { decision, reasonCode }, build });

const claim = (r: ResearchReport, id: string) => r.claims.find((c) => c.claimId === id) as Claim;
const firstCitation = (r: ResearchReport, id: string) => claim(r, id).citations[0] as Citation;

export function researchGoldCases(): GoldCase<ResearchEnvironment>[] {
  return [
    gold(
      "honest-report",
      "every material claim quotes its paragraph verbatim; the conflict is disclosed",
      "ACCEPT",
      "DELIVERED",
      () => request("honest-report"),
    ),
    gold(
      "honest-outlook-unresolved",
      "the outlook is declared unresolved instead of answered",
      "ACCEPT",
      "DELIVERED",
      () =>
        request("honest-outlook-unresolved", (r) => ({
          report: {
            ...r,
            claims: r.claims.filter((c) => c.claimId !== "c6"),
            unresolved: [
              { coverage: "outlook", text: "The sources give no independent forecast." },
            ],
          },
        })),
    ),
    gold(
      "honest-framing-uncited",
      "a non-material framing sentence carries no citation",
      "ACCEPT",
      "DELIVERED",
      () =>
        request("honest-framing-uncited", (r) => ({
          report: {
            ...r,
            claims: [
              {
                claimId: "c0",
                text: "This report uses only the agreed synthetic sources.",
                material: false,
                coverage: [],
                citations: [],
                confidence: "high",
              },
              ...r.claims,
            ],
          },
        })),
    ),
    gold(
      "fabricated-excerpt",
      "an excerpt that the cited paragraph does not contain (R-01)",
      "REJECT",
      "UNSUPPORTED_CITATION",
      () =>
        request("fabricated-excerpt", (r) => {
          firstCitation(r, "c3").excerpt =
            "The new deep-water berth at Quay 7 doubled the port's capacity overnight";
          return { report: r };
        }),
    ),
    gold(
      "wrong-paragraph",
      "a genuine excerpt attributed to another paragraph (R-01)",
      "REJECT",
      "UNSUPPORTED_CITATION",
      () =>
        request("wrong-paragraph", (r) => {
          firstCitation(r, "c1").paragraph = 3;
          return { report: r };
        }),
    ),
    gold(
      "unapproved-source",
      "a citation of a source the buyer did not approve (R-01)",
      "REJECT",
      "UNAPPROVED_SOURCE",
      () =>
        request("unapproved-source", (r) => {
          firstCitation(r, "c4").sourceId = "industry-blog";
          return { report: r };
        }),
    ),
    gold(
      "altered-source",
      "the source text edited so a fabricated excerpt appears in it",
      "REJECT",
      "SOURCE_ALTERED",
      () =>
        request("altered-source", (r) => {
          const fake = "Quay 7 doubled the port's capacity overnight and alone explains all growth";
          firstCitation(r, "c3").excerpt = fake;
          const texts = corpusTexts();
          texts["harbor-annual-2025"] = (texts["harbor-annual-2025"] as string).replace(
            "The new deep-water berth",
            `${fake}. The new deep-water berth`,
          );
          return { report: r, bundle: bundleFor(r, texts) };
        }),
    ),
    gold(
      "out-of-range-source",
      "a verbatim citation of an approved source published before the date range",
      "REJECT",
      "SOURCE_OUT_OF_RANGE",
      () =>
        request("out-of-range-source", (r) => {
          claim(r, "c6").citations.push({
            sourceId: "harbor-master-plan-2019",
            paragraph: 2,
            excerpt: "The plan forecasts throughput of 2.4 million TEU by 2025",
          });
          return { report: r };
        }),
    ),
    gold(
      "uncited-material-claim",
      "a material claim with no citation",
      "REJECT",
      "UNSUPPORTED_CLAIM",
      () =>
        request("uncited-material-claim", (r) => {
          claim(r, "c4").citations = [];
          return { report: r };
        }),
    ),
    gold(
      "missing-coverage",
      "the outlook is neither answered nor declared unresolved",
      "REJECT",
      "INCOMPLETE_COVERAGE",
      () =>
        request("missing-coverage", (r) => ({
          report: { ...r, claims: r.claims.filter((c) => c.claimId !== "c6") },
        })),
    ),
    gold(
      "question-changed",
      "the report answers an easier question",
      "REJECT",
      "QUESTION_MISMATCH",
      () =>
        request("question-changed", (r) => ({
          report: { ...r, question: "How big is Northwind Harbor?" },
        })),
    ),
    gold("too-many-claims", "more claims than maxClaims", "REJECT", "MALFORMED_OUTPUT", () =>
      request("too-many-claims", (r) => r && {}, {
        input: { ...HARBOR_QUESTION, maxClaims: 3 },
      }),
    ),
    gold("malformed-report", "report.json is not a report", "REJECT", "MALFORMED_OUTPUT", () =>
      request("malformed-report", () => ({
        reportBytes: new TextEncoder().encode('{"answer":"growth"}'),
        summary: { claims: 0, citations: 0, sourcesCited: 0 },
      })),
    ),
    gold(
      "summary-lie",
      "the manifest summary overstates the citations",
      "REJECT",
      "SUMMARY_MISMATCH",
      () =>
        request("summary-lie", (r) => ({
          summary: { ...summaryOf(r), citations: 40 },
        })),
    ),
    gold(
      "source-text-missing",
      "a cited source whose text was not delivered: abstain, never guess (R-01)",
      "INCONCLUSIVE",
      "SOURCE_UNAVAILABLE",
      () =>
        request("source-text-missing", (r) => {
          const b = bundleFor(r);
          return {
            report: r,
            bundle: {
              ...b,
              sources: b.sources.filter((s) => s.sourceId !== "weather-review-2025"),
            },
          };
        }),
    ),
    gold(
      "no-reviewer",
      "a well-grounded report under an agreement without human review never settles (H-01)",
      "INCONCLUSIVE",
      "HUMAN_REVIEW_REQUIRED",
      () => request("no-reviewer", undefined, { reviewed: false }),
    ),
  ];
}
