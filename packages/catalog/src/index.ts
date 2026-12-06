/**
 * The reviewed category catalog (PRD v2 §4). These definitions are code: adding or changing one is a
 * reviewed change, and a published definition is immutable (its hash is stored by the registry). Status is
 * not part of a definition: the registry holds it, and only `initialStatus` seeds a new row.
 *
 * Every category except `software.api` starts `planned`: a catalog entry is not a functioning service
 * (PRD v2 §0). A category moves forward only with recorded evidence (`@fedora/domain` catalog rules).
 */
import { agentBenchmarkPlugin } from "@fedora/category-ai-assessment";
import { computeReplayPlugin } from "@fedora/category-compute-batch";
import { humanReviewPlugin } from "@fedora/category-content-generate";
import { dataProvenancePlugin } from "@fedora/category-data-retrieve";
import { dataTransformPlugin } from "@fedora/category-data-transform";
import { documentGroundingPlugin } from "@fedora/category-documents-extract";
import { tenantPolicyPlugin } from "@fedora/category-enterprise-private";
import { monitorCheckPlugin } from "@fedora/category-operations-monitor";
import { researchSourcePlugin } from "@fedora/category-research-report";
import { apiReplayPlugin } from "@fedora/category-software-api";
import { browserReplayPlugin } from "@fedora/category-software-browser";
import { codeTestPlugin } from "@fedora/category-software-code";
import type { CatalogStatusValue } from "@fedora/domain";
import type { CategoryDefinition, RiskTier } from "@fedora/schemas";

export interface CatalogEntry {
  definition: CategoryDefinition;
  /** Status for a category the registry has never seen. Ignored once the row exists. */
  initialStatus: CatalogStatusValue;
  /** Required when initialStatus needs evidence. */
  initialEvidence?: string;
  /** Plan step that builds it (docs/PLAN-v2-platform.md). */
  planStep: number;
}

function category(
  categoryId: string,
  displayName: string,
  description: string,
  allowedRiskTiers: RiskTier[],
  capabilities: [string, string][],
  defaultProfileId: string,
): CategoryDefinition {
  return {
    type: "fedora.category",
    schemaVersion: "2.0",
    categoryId,
    displayName,
    description,
    allowedRiskTiers,
    capabilities: capabilities.map(([capabilityId, d]) => ({ capabilityId, description: d })),
    defaultProfileId,
    namespaceOwner: "platform",
  };
}

const planned = (definition: CategoryDefinition, planStep: number): CatalogEntry => ({
  definition,
  initialStatus: "planned",
  planStep,
});

/**
 * Built and reviewed but deliberately not hireable (e.g. software.code until its sandbox passes a security
 * review on the deployment host, ADR-011).
 */
const implemented = (definition: CategoryDefinition, planStep: number): CatalogEntry => ({
  definition,
  initialStatus: "implemented",
  planStep,
});

/** A category whose reviewed profile passed its local evidence (not yet run on Aevum). */
const tested = (
  definition: CategoryDefinition,
  planStep: number,
  evidence: string,
): CatalogEntry => ({
  definition,
  initialStatus: "tested_local",
  initialEvidence: evidence,
  planStep,
});

export const CATEGORY_CATALOG: readonly CatalogEntry[] = [
  {
    definition: category(
      "software.api",
      "API validation",
      "Run a pinned suite of assertions against an approved staging API; the evaluator replays it independently. A valid report that finds defects is a delivered job.",
      ["low"],
      [["api.validate", "Validate API status codes and response schemas against a pinned suite."]],
      "api-replay-v1",
    ),
    initialStatus: "active_testnet",
    initialEvidence:
      "docs/aevum-deployment.md (live end-to-end run on QDay Aevum, 2026-12-05); docs/release-evidence/F0-baseline.md",
    planStep: 0,
  },
  tested(
    category(
      "software.browser",
      "Browser and release verification",
      "Run versioned user-journey steps against an approved staging site with synthetic data; the evaluator reruns them in a fresh browser session.",
      ["low", "supervised"],
      [
        ["browser.journey", "Check a scripted user journey on a pinned release."],
        ["browser.release-check", "Verify a release against agreed browser assertions."],
      ],
      "browser-replay-v1",
    ),
    8,
    "categories/software-browser/test (14 gold cases; real Chromium observations and confinement); docs/release-evidence/step-8-software-ai.md",
  ),
  implemented(
    category(
      "software.code",
      "Code validation",
      "Inspect or repair code in an isolated checkout; the evaluator applies the patch to a clean checkout and runs pinned and hidden tests. No merge or deployment.",
      ["low", "supervised"],
      [
        ["code.inspect", "Report known test failures and review findings."],
        ["code.repair", "Deliver a patch that satisfies agreed tests."],
      ],
      "code-test-v1",
    ),
    8,
  ),
  tested(
    category(
      "ai.assessment",
      "AI agent assessment",
      "Assess an agent on known-answer and hidden tasks with repeated trials, cost, latency and policy checks. Paid for a valid assessment, never for a passing grade.",
      ["low", "supervised"],
      [
        ["agent.reliability", "Measure task reliability over repeated trials."],
        [
          "agent.injection-resilience",
          "Measure resistance to prompt injection with synthetic fixtures.",
        ],
      ],
      "agent-benchmark-v1",
    ),
    8,
    "categories/ai-assessment/test (15 gold cases; real candidate protocol); docs/release-evidence/step-8-software-ai.md",
  ),
  tested(
    category(
      "data.retrieve",
      "Verified data retrieval",
      "Retrieve data from allowed, licensed sources with per-record provenance; the evaluator checks schema, freshness, provenance and a sample against the sources.",
      ["low", "supervised"],
      [["data.retrieve", "Retrieve records with provenance from allowed sources."]],
      "data-provenance-v1",
    ),
    7,
    "categories/data-retrieve/test (conformance and cross-implementation); docs/release-evidence/step-7-deterministic.md",
  ),
  tested(
    category(
      "data.transform",
      "Data transformation",
      "Normalize, deduplicate or aggregate a structured dataset under an agreed recipe; the evaluator recomputes the transformation and checks row and total conservation.",
      ["low"],
      [
        ["csv.normalize", "Normalize a CSV or JSON dataset to an agreed schema."],
        ["csv.deduplicate", "Deduplicate records by explicit keys."],
        ["data.aggregate", "Aggregate records under agreed rounding rules."],
      ],
      "data-transform-v1",
    ),
    6,
    "categories/data-transform/test (conformance: 16 gold cases, determinism, tamper; TypeScript and Python " +
      "implementations agree on 403 inputs); apps/orchestrator/test-integration/e2e-v2.test.ts (settled locally); " +
      "docs/release-evidence/step-6-data-transform.md",
  ),
  tested(
    category(
      "research.report",
      "Evidence-backed research",
      "Produce a report with a claim-to-source map; the evaluator resolves citations and checks support and coverage, with human acceptance for nuanced conclusions.",
      ["supervised"],
      [["research.report", "Write a sourced report on an agreed question."]],
      "research-source-v1",
    ),
    9,
    "categories/research-report/test (16 gold cases; human review required, ADR-012); " +
      "apps/orchestrator/test-integration/e2e-review.test.ts (H-01, H-02, R-01 settled locally); " +
      "docs/release-evidence/step-9-review.md",
  ),
  tested(
    category(
      "documents.extract",
      "Document extraction",
      "Extract structured fields with page-level evidence from authorized documents; the evaluator checks grounding and arithmetic and escalates uncertain fields.",
      ["supervised"],
      [
        ["document.extract-fields", "Extract agreed fields with evidence references."],
        ["document.classify", "Classify documents into agreed classes."],
      ],
      "document-grounding-v1",
    ),
    9,
    "categories/documents-extract/test (21 gold cases; TypeScript and Python agree on 406 invoices); " +
      "apps/orchestrator/test-integration/e2e-review.test.ts (DOC-01 settled locally); " +
      "docs/release-evidence/step-9-review.md",
  ),
  tested(
    category(
      "compute.batch",
      "Bounded computation",
      "Run a reviewed, deterministic computation on a typed dataset; the evaluator recomputes it or checks stated invariants within a frozen tolerance.",
      ["low"],
      [
        ["compute.statistics", "Compute agreed statistics deterministically."],
        ["compute.aggregate", "Aggregate a dataset under a reviewed algorithm."],
      ],
      "compute-replay-v1",
    ),
    7,
    "categories/compute-batch/test (conformance and cross-implementation); docs/release-evidence/step-7-deterministic.md",
  ),
  tested(
    category(
      "content.generate",
      "Reviewed content",
      "Deliver copy or design artifacts with usage rights; automated checks cover format and completeness, and a human accepts quality within a set window.",
      ["supervised"],
      [
        ["content.copy", "Write copy to an agreed brief."],
        ["content.design", "Produce design artifacts to an agreed brief."],
      ],
      "human-review-v1",
    ),
    11,
    "categories/content-generate/test (13 gold cases; human review required, ADR-012); " +
      "apps/orchestrator/test-integration/e2e-operations.test.ts (settled locally); docs/release-evidence/step-11-operations.md",
  ),
  tested(
    category(
      "operations.monitor",
      "Scheduled checks",
      "Run authorized checks on a schedule under a bounded mandate; an outage is a valid finding, a check not performed is not.",
      ["low"],
      [["monitor.endpoint-check", "Check an authorized endpoint on a schedule."]],
      "monitor-check-v1",
    ),
    11,
    "categories/operations-monitor/test (12 gold cases; real staging fixture up and down); " +
      "apps/orchestrator/test-integration/e2e-operations.test.ts (settled locally); docs/release-evidence/step-11-operations.md",
  ),
  planned(
    category(
      "operations.workflow",
      "Approved workflows",
      "Run a versioned graph of approved service steps within one budget; each paid step is its own fixed-price job.",
      ["supervised"],
      [["workflow.run", "Run an approved multi-step workflow."]],
      "workflow-receipt-v1",
    ),
    11,
  ),
  tested(
    category(
      "enterprise.private",
      "Private enterprise services",
      "Services visible only to approved tenants and run in a customer-controlled runtime; the domain evaluator still applies.",
      ["supervised"],
      [["private.service", "Run a customer-approved private service."]],
      "tenant-policy-v1",
    ),
    14,
    "categories/enterprise-private/test (11 gold cases); apps/gateway/test (E-02, local audit, no raw data leaves); " +
      "apps/orchestrator/test-integration/e2e-gateway.test.ts (settled locally); docs/release-evidence/step-14-gateway.md",
  ),
];

/**
 * v1 service versions carry `capability` and `evaluationProfile` instead of a category. Only these exact
 * pairs are backfilled into the v2 registry; anything else stays uncategorized (ADR-010 §8).
 */
export const LEGACY_V1_MAPPING: readonly {
  capability: string;
  evaluationProfile: string;
  categoryId: string;
  capabilityId: string;
}[] = [
  {
    capability: "api_validation",
    evaluationProfile: "api-replay-v1",
    categoryId: "software.api",
    capabilityId: "api.validate",
  },
];

export function catalogEntry(categoryId: string): CatalogEntry | undefined {
  return CATEGORY_CATALOG.find((e) => e.definition.categoryId === categoryId);
}

/**
 * Reviewed profile plugins, registered statically (ADR-010 §5). The API registers their descriptors; the
 * evaluator runs their verifiers. Status is seeded from evidence, never asserted.
 */
export const REVIEWED_PROFILES = [
  {
    plugin: apiReplayPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/software-api/test/conformance.test.ts (13 gold cases, determinism and tamper cases, pnpm check); " +
      "docs/release-evidence/step-4-plugin-sdk.md",
  },
  {
    plugin: dataTransformPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/data-transform/test/conformance.test.ts (16 gold cases, determinism and tamper cases); " +
      "categories/data-transform/test/cross-impl.test.ts; docs/release-evidence/step-6-data-transform.md",
  },
  {
    plugin: computeReplayPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/compute-batch/test (14 gold cases; TypeScript and Python agree on 405 inputs); " +
      "docs/release-evidence/step-7-deterministic.md",
  },
  {
    plugin: dataProvenancePlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/data-retrieve/test (15 gold cases; two reference retrievers agree against a live source); " +
      "docs/release-evidence/step-7-deterministic.md",
  },
  {
    plugin: browserReplayPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/software-browser/test (14 gold cases; real Chromium observations and confinement); " +
      "docs/release-evidence/step-8-software-ai.md",
  },
  {
    // ADR-011: registered and reviewed, NOT hireable until gVisor and a security review on the host.
    plugin: codeTestPlugin,
    initialStatus: "implemented" as const,
  },
  {
    plugin: researchSourcePlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/research-report/test (16 gold cases; human review required, ADR-012); " +
      "docs/release-evidence/step-9-review.md",
  },
  {
    plugin: documentGroundingPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/documents-extract/test (21 gold cases; TypeScript and Python agree on 406 invoices); " +
      "docs/release-evidence/step-9-review.md",
  },
  {
    plugin: humanReviewPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/content-generate/test (13 gold cases; human review required, ADR-012); " +
      "docs/release-evidence/step-11-operations.md",
  },
  {
    plugin: monitorCheckPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/operations-monitor/test (12 gold cases; real staging fixture up and down); " +
      "docs/release-evidence/step-11-operations.md",
  },
  {
    plugin: tenantPolicyPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/enterprise-private/test (11 gold cases); apps/gateway/test; docs/release-evidence/step-14-gateway.md",
  },
  {
    plugin: agentBenchmarkPlugin,
    initialStatus: "tested_local" as const,
    initialEvidence:
      "categories/ai-assessment/test (15 gold cases; real candidate protocol); docs/release-evidence/step-8-software-ai.md",
  },
] as const;
