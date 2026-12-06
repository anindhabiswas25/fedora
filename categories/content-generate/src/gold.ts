/**
 * human-review-v1 gold set. Objective failures are rejected; an in-spec deliverable is only a proposal for
 * the agreed human reviewer, and without review terms the profile abstains (F3: no settlement on
 * unreviewed output).
 */
import { canonicalize, type Hex32 } from "@fedora/domain";
import { type EvaluationRequest, type GoldCase, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import {
  CONTENT_FILE,
  type ContentBrief,
  contentSummaryOf,
  RIGHTS_FILE,
  type RightsStatement,
} from "./content.ts";
import { HUMAN_REVIEW_V1 } from "./descriptor.ts";
import { buildContentEvidence } from "./evidence.ts";
import { LAUNCH_BRIEF, LAUNCH_NOTE, LAUNCH_RIGHTS } from "./fixtures.ts";
import type { ContentEnvironment } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.human-review-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
const REVIEWER = addr("reviewer");

function agreementFor(brief: ContentBrief, caseId: string, reviewed: boolean): AgreementV2 {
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
    categoryId: "content.generate",
    capability: "content.copy",
    profile: profileRefOf(HUMAN_REVIEW_V1),
    input: brief as unknown as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: HUMAN_REVIEW_V1.schemas.output,
    requiredArtifacts: [...HUMAN_REVIEW_V1.requiredArtifacts],
    scope: { allowedOperations: ["generate"], production: false },
    riskTier: "supervised",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "300000", evaluator: "250000", platform: "150000" },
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
            rubric: "Accept if the note is accurate, clear and on brief.",
            onNoDecision: "expire-refund" as const,
          },
        }
      : {}),
  };
}

async function request(
  caseId: string,
  o: {
    text?: string;
    rights?: RightsStatement;
    rightsBytes?: Uint8Array;
    brief?: ContentBrief;
    reviewed?: boolean;
    summary?: object;
  } = {},
): Promise<EvaluationRequest<ContentEnvironment>> {
  const agreement = agreementFor(o.brief ?? LAUNCH_BRIEF, caseId, o.reviewed ?? true);
  const text = o.text ?? LAUNCH_NOTE;
  const files = {
    [CONTENT_FILE]: new TextEncoder().encode(text),
    [RIGHTS_FILE]:
      o.rightsBytes ?? new TextEncoder().encode(canonicalize((o.rights ?? LAUNCH_RIGHTS) as never)),
  };
  const e = buildContentEvidence({
    agreement,
    files,
    summary: (o.summary as Record<string, unknown>) ?? contentSummaryOf(text),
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
  build: () => Promise<EvaluationRequest<ContentEnvironment>>,
): GoldCase<ContentEnvironment> => ({ id, description, expect: { decision, reasonCode }, build });

export function contentGoldCases(): GoldCase<ContentEnvironment>[] {
  return [
    gold("on-brief", "an in-spec note, proposed to the reviewer", "ACCEPT", "DELIVERED", () =>
      request("on-brief"),
    ),
    gold(
      "on-brief-with-licensed-material",
      "a note quoting CC-BY material, declared",
      "ACCEPT",
      "DELIVERED",
      () =>
        request("on-brief-with-licensed-material", {
          rights: {
            ...LAUNCH_RIGHTS,
            thirdPartyMaterial: [
              { source: "Harmonic constants table (synthetic)", license: "cc-by-4.0" },
            ],
          },
        }),
    ),
    gold("too-short", "fewer words than agreed", "REJECT", "OUT_OF_SPEC", () =>
      request("too-short", { text: "# Tidewater\n\n## Install\n\n## Licence\n\nSoon.\n" }),
    ),
    gold("too-long", "more words than agreed", "REJECT", "OUT_OF_SPEC", () =>
      request("too-long", { text: `${LAUNCH_NOTE}\n${"tide ".repeat(300)}\n` }),
    ),
    gold("missing-section", "the Licence section left out", "REJECT", "MISSING_SECTION", () =>
      request("missing-section", { text: LAUNCH_NOTE.replace("## Licence", "## Terms") }),
    ),
    gold("forbidden-claim", "a claim the brief forbids", "REJECT", "FORBIDDEN_CONTENT", () =>
      request("forbidden-claim", {
        text: LAUNCH_NOTE.replace("It is a small,", "Accuracy is guaranteed. It is a small,"),
      }),
    ),
    gold(
      "wrong-license",
      "an exclusive assignment declared instead",
      "REJECT",
      "RIGHTS_MISMATCH",
      () =>
        request("wrong-license", { rights: { ...LAUNCH_RIGHTS, license: "exclusive-assignment" } }),
    ),
    gold("not-original", "the work declared not original", "REJECT", "RIGHTS_MISMATCH", () =>
      request("not-original", { rights: { ...LAUNCH_RIGHTS, originalWork: false } }),
    ),
    gold(
      "unlicensed-material",
      "third-party material without an allowed license",
      "REJECT",
      "UNLICENSED_MATERIAL",
      () =>
        request("unlicensed-material", {
          rights: {
            ...LAUNCH_RIGHTS,
            thirdPartyMaterial: [{ source: "a stock photo site", license: "unknown" }],
          },
        }),
    ),
    gold("not-utf8", "content.md is not UTF-8", "REJECT", "MALFORMED_OUTPUT", () =>
      request("not-utf8", { text: "\u0007# bell\n" }),
    ),
    gold("rights-not-json", "rights.json is not JSON", "REJECT", "MALFORMED_OUTPUT", () =>
      request("rights-not-json", { rightsBytes: new TextEncoder().encode("all rights reserved") }),
    ),
    gold("summary-lie", "the manifest overstates the words", "REJECT", "SUMMARY_MISMATCH", () =>
      request("summary-lie", { summary: { words: 900, headings: 3 } }),
    ),
    gold(
      "no-reviewer",
      "an in-spec note without review terms never settles",
      "INCONCLUSIVE",
      "HUMAN_REVIEW_REQUIRED",
      () => request("no-reviewer", { reviewed: false }),
    ),
  ];
}
