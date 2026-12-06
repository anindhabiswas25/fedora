import { randomUUID } from "node:crypto";
import {
  type BuyerClient,
  FedoraApiError,
  type IntentV2,
  type JobStatus,
  type QuoteV2,
  type Receipt,
} from "@fedora/buyer-sdk";
import { canonicalize, formatTokenAmount, parseTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import { quoteFromAgreement, quoteToWire, termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import type { Address, Hex } from "viem";
import { preparedMismatch } from "../gateway.ts";
import type { FundingSigner } from "../signer.ts";
import type { ModelUsage } from "./model.ts";
import { type PlannerCategory, type PlannerV2, type PlanV2, validatePlan } from "./planner.ts";

/**
 * Buyer agent v2 (plan Step 10; PRD v2 §15). Any category, same rule as v1: every decision that matters is
 * made outside the model.
 *
 *   request → planner proposal (untrusted) → schema → workspace and policy → intent → /v2/intents/normalize
 *   → quote → independent agreement check → human approval above the auto-fund limit → scoped signer
 *   → job tracking → receipt-backed report
 *
 * The model chooses among names it was shown. The input payload, the mandate, the budget ceiling, the data
 * class and any human reviewer come from the buyer's workspace and policy, never from the model or the
 * request text. A run funds at most once.
 */
export interface WorkspaceInputV2 {
  /** The reference the planner may choose, e.g. "q4-sales-totals". */
  ref: string;
  title: string;
  description: string;
  categoryId: string;
  /** Capabilities this input may be bought for. */
  capabilities: string[];
  /** The profile input, exactly as the buyer approved it. Never shown to the model. */
  input: Record<string, unknown>;
  requiredProfileId?: string;
  /** The profile settles only on human review: the policy's reviewer is named in the intent. */
  review?: boolean;
}

export interface AgentPolicyV2 {
  chainId: number;
  vault: Address;
  mandateId: Hex;
  /** Ceiling per job, base units; a planner budget above it stops the run. */
  maxPerJobBaseUnits: bigint;
  /** Jobs up to this total are funded without a human; 0n means a human approves every job. */
  autoFundMaxBaseUnits: bigint;
  /** The platform's automated evaluator, expected on jobs without review. */
  evaluator: Address;
  platform?: Address;
  /** The human reviewer used for review-only profiles (ADR-012). */
  reviewer?: { address: Address; rubric: string };
  maxDurationSeconds: number;
  /** If set, only these categories may be bought. */
  allowedCategories?: string[];
}

export interface AgentV2Options {
  client: BuyerClient;
  planner: PlannerV2;
  signer: FundingSigner;
  policy: AgentPolicyV2;
  workspace: WorkspaceInputV2[];
  /** Catalog descriptions the planner may see (defaults to the API's categories). */
  categories?: PlannerCategory[];
  maxPlannerAttempts?: number;
  /** Status polling while the job runs. */
  pollIntervalMs?: number;
  maxWaitMs?: number;
  /** Called between status checks (tests advance the platform here). */
  onWait?: () => Promise<void>;
}

export interface ReportV2 {
  jobId: Hex;
  categoryId: string;
  profile: unknown;
  total: string;
  status: string;
  settlementPath: string | null;
  deliveryVerdict: string | null;
  reasonCode: string | null;
  subjectOutcome: unknown;
  reviewer: string | null;
  claims: { role: string; paid: boolean }[];
}

interface RunInfo {
  runId: string;
  planner: { name: string; model: string | null; usage: ModelUsage[] };
  plan: PlanV2 | null;
  steps: string[];
}

export type AgentV2Outcome = RunInfo &
  (
    | { status: "BLOCKED"; stage: string; code: string; reasons: string[] }
    | { status: "NEEDS_HUMAN"; kind: "clarify"; question: string }
    | {
        status: "NEEDS_HUMAN";
        kind: "approval";
        quote: { quoteId: string; jobId: Hex; termsHash: Hex; total: string };
      }
    | { status: "COMPLETED"; report: ReportV2 }
    | { status: "LIMIT_REACHED"; jobId: Hex; note: string }
  );

const FINAL = new Set(["COMPLETED", "REJECTED", "EXPIRED"]);
const lower = (s: string) => s.toLowerCase();

export function createBuyerAgentV2(o: AgentV2Options) {
  const maxAttempts = o.maxPlannerAttempts ?? 2;

  async function plannerContext() {
    const categories =
      o.categories ??
      (await o.client.v2.categories({ hireable: true })).data.map((c) => ({
        categoryId: c.categoryId,
        displayName: c.displayName,
        description: c.displayName,
        capabilities: c.capabilities.map((x) => ({
          capabilityId: x.capabilityId,
          description: x.description ?? "",
        })),
      }));
    const allowed = new Set(o.policy.allowedCategories ?? categories.map((c) => c.categoryId));
    return {
      categories: categories.filter((c) => allowed.has(c.categoryId)),
      inputs: o.workspace
        .filter((w) => allowed.has(w.categoryId))
        .map((w) => ({
          ref: w.ref,
          title: w.title,
          categoryId: w.categoryId,
          description: w.description,
        })),
    };
  }

  /** The checks the agent makes on the signed agreement itself, independently of the API. */
  function checkAgreement(
    q: QuoteV2,
    w: WorkspaceInputV2,
    capability: string,
    budget: bigint,
  ): string[] {
    const a = q.agreement as unknown as AgreementV2;
    const p = o.policy;
    const problems: string[] = [];
    if (a.schemaVersion !== "2.0") problems.push("schemaVersion");
    if (lower(termsHash(a)) !== lower(q.termsHash)) problems.push("termsHash");
    if (a.chainId !== p.chainId) problems.push("chainId");
    if (lower(a.vault) !== lower(p.vault)) problems.push("vault");
    if (lower(a.mandateId) !== lower(p.mandateId)) problems.push("mandateId");
    if (a.categoryId !== w.categoryId) problems.push("categoryId");
    if (a.capability !== capability) problems.push("capability");
    if (w.requiredProfileId && a.profile.id !== w.requiredProfileId) problems.push("profile");
    if (canonicalize(a.input as never) !== canonicalize(w.input as never)) problems.push("input");
    if (a.scope.production !== false) problems.push("scope.production");
    if (a.dataPolicy.class !== "public") problems.push("dataPolicy.class");
    const evaluator = w.review ? p.reviewer?.address : p.evaluator;
    if (!evaluator || lower(a.evaluator) !== lower(evaluator)) problems.push("evaluator");
    if (w.review) {
      if (!a.review || lower(a.review.reviewer) !== lower(evaluator ?? ""))
        problems.push("review.reviewer");
      if (a.review?.rubric !== p.reviewer?.rubric) problems.push("review.rubric");
    } else if (a.review) problems.push("review");
    if (p.platform && lower(a.platform) !== lower(p.platform)) problems.push("platform");
    const total = BigInt(a.price.worker) + BigInt(a.price.evaluator) + BigInt(a.price.platform);
    if (total > budget) problems.push("total");
    if (q.status !== "SIGNED" || !q.signature) problems.push("signature");
    return problems;
  }

  async function run(request: string, signal?: AbortSignal): Promise<AgentV2Outcome> {
    const info: RunInfo = {
      runId: `run_${randomUUID()}`,
      planner: { name: o.planner.name, model: o.planner.model, usage: [] },
      plan: null,
      steps: [],
    };
    const blocked = (stage: string, code: string, reasons: string[]): AgentV2Outcome => ({
      ...info,
      status: "BLOCKED",
      stage,
      code,
      reasons,
    });

    // 1. Plan (untrusted), bounded attempts.
    const ctx = await plannerContext();
    let plan: PlanV2 | null = null;
    let lastIssues: string[] = [];
    for (let i = 0; i < maxAttempts && !plan; i++) {
      const r = await o.planner.propose(request, ctx, signal);
      if (r.usage) info.planner.usage.push(r.usage);
      const v = validatePlan(r.output);
      if (v.ok) plan = v.plan;
      else lastIssues = v.issues;
    }
    if (!plan) return blocked("plan", "PLANNER_OUTPUT_INVALID", lastIssues);
    info.plan = plan;
    info.steps.push("planned");
    if (plan.kind === "clarify")
      return { ...info, status: "NEEDS_HUMAN", kind: "clarify", question: plan.question };

    // 2. Workspace and policy: the reference must be an approved input of exactly that category.
    const w = o.workspace.find((x) => x.ref === plan.inputRef);
    if (!w) return blocked("policy", "INPUT_NOT_APPROVED", [`unknown input ${plan.inputRef}`]);
    if (w.categoryId !== plan.categoryId)
      return blocked("policy", "CATEGORY_MISMATCH", [
        `${plan.inputRef} is for ${w.categoryId}, not ${plan.categoryId}`,
      ]);
    if (o.policy.allowedCategories && !o.policy.allowedCategories.includes(w.categoryId))
      return blocked("policy", "CATEGORY_NOT_ALLOWED", [w.categoryId]);
    if (!w.capabilities.includes(plan.capability))
      return blocked("policy", "CAPABILITY_NOT_ALLOWED", [plan.capability]);
    let budget = o.policy.maxPerJobBaseUnits;
    if (plan.maxTotal !== null) {
      const asked = parseTokenAmount(plan.maxTotal, TUSD8_DECIMALS);
      if (asked > o.policy.maxPerJobBaseUnits)
        return blocked("policy", "BUDGET_EXCEEDED", [
          `${plan.maxTotal} tUSD8 is above the per-job limit of ${formatTokenAmount(o.policy.maxPerJobBaseUnits, TUSD8_DECIMALS)}`,
        ]);
      budget = asked;
    }
    if (w.review && !o.policy.reviewer)
      return blocked("policy", "REVIEWER_REQUIRED", [
        `${w.categoryId} settles only on human review`,
      ]);
    info.steps.push("policy");

    // 3. Intent: every field from the workspace and policy; the API normalizes it deterministically.
    const intent: IntentV2 = {
      type: "fedora.intent",
      schemaVersion: "2.0",
      categoryId: w.categoryId,
      requiredCapabilities: [plan.capability],
      ...(w.requiredProfileId ? { requiredProfileId: w.requiredProfileId } : {}),
      input: w.input,
      acceptance: {},
      dataClass: "public",
      maxTotalBaseUnits: budget.toString(),
      maxDurationSeconds: o.policy.maxDurationSeconds,
      mandateId: o.policy.mandateId,
      ...(w.review && o.policy.reviewer
        ? { review: { reviewer: o.policy.reviewer.address, rubric: o.policy.reviewer.rubric } }
        : {}),
    };
    let quote: QuoteV2;
    try {
      const n = await o.client.v2.normalizeIntent(intent);
      if (n.eligible.length === 0)
        return blocked(
          "discover",
          "NO_ELIGIBLE_SERVICE",
          n.excluded.flatMap((x) => x.reasons.map((r) => `${x.serviceVersionId}: ${r}`)),
        );
      info.steps.push("normalized");
      const q = await o.client.v2.requestQuote(intent, { idempotencyKey: `${info.runId}:quote` });
      quote = await o.client.v2.waitForSignedQuote(q.quoteId, { timeoutMs: 60_000 });
    } catch (e) {
      if (e instanceof FedoraApiError)
        return blocked("quote", e.code, [
          `${e.message} ${JSON.stringify(e.details ?? {})}`.slice(0, 500),
        ]);
      throw e;
    }
    info.steps.push("quoted");

    // 4. Independent agreement check.
    const problems = checkAgreement(quote, w, plan.capability, budget);
    if (problems.length > 0) return blocked("agreement", "AGREEMENT_INVALID", problems);
    info.steps.push("agreement-checked");
    const a = quote.agreement as unknown as AgreementV2;
    const total = BigInt(a.price.worker) + BigInt(a.price.evaluator) + BigInt(a.price.platform);
    if (total > o.policy.autoFundMaxBaseUnits)
      return {
        ...info,
        status: "NEEDS_HUMAN",
        kind: "approval",
        quote: {
          quoteId: quote.quoteId,
          jobId: quote.jobId,
          termsHash: quote.termsHash,
          total: formatTokenAmount(total, TUSD8_DECIMALS),
        },
      };

    // 5. Fund once, through the scoped signer, with the prepared call checked against the agreement.
    const expected = quoteFromAgreement(a);
    try {
      const prep = await o.client.v2.prepareJob(quote.quoteId, o.policy.mandateId, {
        idempotencyKey: `${info.runId}:prepare`,
      });
      const mismatch = preparedMismatch(prep, expected, o.policy);
      if (mismatch.length > 0) return blocked("fund", "PREPARED_TX_MISMATCH", mismatch);
      const funded = await o.signer.fund({ ...prep.transaction, expect: quoteToWire(expected) });
      if (!funded.ok) return blocked("fund", "SIGNER_REFUSED", funded.reasons);
      await o.client.v2.reportFunding(quote.jobId, funded.txHash, {
        idempotencyKey: `${info.runId}:fund`,
      });
    } catch (e) {
      if (e instanceof FedoraApiError) return blocked("fund", e.code, [e.message]);
      throw e;
    }
    info.steps.push("funded");

    // 6. Track until final, within a time budget; then report from the receipt only.
    const end = Date.now() + (o.maxWaitMs ?? 10 * 60_000);
    let job: JobStatus = await o.client.v2.getJob(quote.jobId);
    while (!FINAL.has(job.status)) {
      if (Date.now() > end)
        return {
          ...info,
          status: "LIMIT_REACHED",
          jobId: quote.jobId,
          note: `job is ${job.status}; the keeper expires it after its deadline if nothing happens`,
        };
      if (o.onWait) await o.onWait();
      else await new Promise((r) => setTimeout(r, o.pollIntervalMs ?? 1_000));
      job = await o.client.v2.getJob(quote.jobId);
    }
    const r: Receipt = await o.client.v2.getReceipt(quote.jobId);
    const out = r.outcome as Record<string, unknown>;
    info.steps.push("reported");
    return {
      ...info,
      status: "COMPLETED",
      report: {
        jobId: quote.jobId,
        categoryId: a.categoryId,
        profile: a.profile,
        total: formatTokenAmount(total, TUSD8_DECIMALS),
        status: job.status,
        settlementPath: (out.settlementPath as string | null) ?? null,
        deliveryVerdict: (out.deliveryVerdict as string | null) ?? null,
        reasonCode: (out.reasonCode as string | null) ?? null,
        subjectOutcome: out.subjectOutcome ?? null,
        reviewer: ((out.review as { reviewer?: string } | undefined)?.reviewer as string) ?? null,
        claims: (r.claims as { role: string; paid: boolean }[]).map((c) => ({
          role: c.role,
          paid: c.paid,
        })),
      },
    };
  }

  return { run, plannerContext };
}
