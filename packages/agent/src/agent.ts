import { randomUUID } from "node:crypto";
import type { BuyerClient, JobStatus, Receipt, Target } from "@fedora/buyer-sdk";
import { formatTokenAmount, parseTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import type { Hex } from "viem";
import {
  type AgentLimits,
  type AgentPolicy,
  type AgreementCheck,
  createGateway,
  type HumanReviewRequest,
  type ToolCallLog,
  type ToolResult,
  type VerifiedEvidence,
} from "./gateway.ts";
import {
  type Planner,
  type PlannerContext,
  type PlannerUsage,
  templatePlanner,
} from "./planner.ts";
import { type TaskProposal, validateProposal } from "./proposal.ts";
import { type AgentReport, buildReport } from "./report.ts";
import type { FundingSigner } from "./signer.ts";
import { TEMPLATES, templateById } from "./templates.ts";

/**
 * The buyer agent (PRD §15): request → planner proposal → schema → policy → discovery → quote →
 * independent agreement check → human approval (unless within the auto-fund limit) → scoped signer →
 * tracking → evidence-backed report. Every decision that matters is made outside the planner.
 */
export interface AgentOptions {
  client: BuyerClient;
  signer: FundingSigner;
  policy: AgentPolicy;
  planner?: Planner;
  limits?: Partial<AgentLimits>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface RunInfo {
  runId: string;
  planner: { name: string; model: string | null; usage: PlannerUsage[] };
  log: ToolCallLog[];
}

export type AgentOutcome = RunInfo &
  (
    | { status: "BLOCKED"; stage: string; code: string; reasons: string[] }
    | {
        status: "NEEDS_HUMAN";
        review: HumanReviewRequest;
        quote?: { quoteId: string; jobId: Hex; total: string; check: AgreementCheck };
      }
    | { status: "LIMIT_REACHED"; reasons: string[]; jobId?: Hex; note: string }
    | { status: "COMPLETED"; report: AgentReport }
  );

const FINAL = new Set(["COMPLETED", "REJECTED", "EXPIRED"]);

export function createAgent(o: AgentOptions) {
  const planner = o.planner ?? templatePlanner();
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  function session() {
    const gateway = createGateway({
      client: o.client,
      signer: o.signer,
      policy: o.policy,
      ...(o.limits ? { limits: o.limits } : {}),
      ...(o.now ? { now: o.now } : {}),
    });
    const info: RunInfo = {
      runId: `run_${randomUUID()}`,
      planner: { name: planner.name, model: planner.model, usage: [] },
      log: gateway.log,
    };
    const blocked = (
      stage: string,
      r: ToolResult | { code: string; reasons: string[] },
    ): AgentOutcome => {
      const e = "ok" in r ? (r.ok ? { code: "UNKNOWN", reasons: [] } : r.error) : r;
      return {
        ...info,
        status: "BLOCKED",
        stage,
        code: e.code,
        reasons: ("reasons" in e && e.reasons) || ("message" in e ? [String(e.message)] : []),
      };
    };
    const needsHuman = async (
      reason: string,
      quote?: Extract<AgentOutcome, { status: "NEEDS_HUMAN" }>["quote"],
    ) => {
      const r = await gateway.invoke("request_human_review", {
        reason,
        ...(quote ? { quoteId: quote.quoteId } : {}),
      });
      if (!r.ok) return blocked("review", r);
      return {
        ...info,
        status: "NEEDS_HUMAN",
        review: r.data as HumanReviewRequest,
        ...(quote ? { quote } : {}),
      } as AgentOutcome;
    };
    return { gateway, info, blocked, needsHuman };
  }

  /** Phase 1: plan, check, quote. Funds only if the job is within the auto-fund limit. */
  async function run(request: string): Promise<AgentOutcome> {
    const s = session();
    const { gateway, info, blocked, needsHuman } = s;

    // 1. Proposal: untrusted planner output, schema-checked, with a bounded number of attempts.
    const targets = [...(await gateway.approvedTargets()).values()].filter((t) => !t.revoked);
    const ctx: PlannerContext = {
      templates: TEMPLATES.map(({ id, title, description }) => ({ id, title, description })),
      targets: targets.map((t) => ({
        id: t.id,
        name: t.name,
        baseUrl: t.baseUrl,
        suites: t.suites.map((x) => x.suiteId),
      })),
    };
    let proposal: TaskProposal | null = null;
    let issues: string[] = [];
    for (let attempt = 1; attempt <= gateway.limits.maxPlannerAttempts; attempt++) {
      if (gateway.deadlineReached())
        return {
          ...info,
          status: "LIMIT_REACHED",
          reasons: ["WALL_TIME"],
          note: "planning ran out of time",
        };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60_000);
      let raw: unknown;
      try {
        const out = await planner.propose(request, ctx, controller.signal);
        raw = out.output;
        if (out.usage) info.planner.usage.push(out.usage);
      } catch (e) {
        issues = [`planner failed: ${(e as Error).message.slice(0, 200)}`];
        continue;
      } finally {
        clearTimeout(timer);
      }
      const v = validateProposal(raw);
      if (!v.ok) {
        issues = v.issues;
        continue;
      }
      if (v.value.kind === "clarify")
        return needsHuman(`clarification needed: ${v.value.question}`);
      proposal = v.value;
      break;
    }
    if (!proposal) return blocked("proposal", { code: "INVALID_PROPOSAL", reasons: issues });

    // 2. Policy, outside the planner: template, target, suite, budget.
    const template = templateById(proposal.template);
    if (!template)
      return blocked("policy", { code: "TEMPLATE_UNKNOWN", reasons: [proposal.template] });
    if (!proposal.target)
      return needsHuman("which approved target should be tested? The request does not say.");
    const target = resolveTarget(targets, proposal.target);
    if (!target)
      return blocked("policy", {
        code: "TARGET_NOT_APPROVED",
        reasons: ["target is not an approved target of this tenant"],
      });
    const suites = target.suites.filter((x) => x.profile === template.profile);
    let suiteId = proposal.suite;
    if (suiteId && !suites.some((x) => x.suiteId === suiteId)) {
      return blocked("policy", {
        code: "SUITE_NOT_ALLOWED",
        reasons: [`suite ${suiteId} is not permitted on ${target.name}`],
      });
    }
    if (!suiteId) {
      if (suites.length !== 1) {
        return needsHuman(
          `which suite should run on ${target.name}? Permitted: ${suites.map((x) => x.suiteId).join(", ") || "none"}.`,
        );
      }
      suiteId = (suites[0] as (typeof suites)[number]).suiteId;
    }
    let budget = o.policy.maxPerJobBaseUnits;
    if (proposal.maxTotal) {
      const asked = parseTokenAmount(proposal.maxTotal, TUSD8_DECIMALS);
      if (asked > o.policy.maxPerJobBaseUnits) {
        return blocked("policy", {
          code: "BUDGET_EXCEEDED",
          reasons: [
            `asked ${proposal.maxTotal} tUSD8; this agent may commit at most ${formatTokenAmount(o.policy.maxPerJobBaseUnits, TUSD8_DECIMALS)} tUSD8 per job`,
          ],
        });
      }
      budget = asked;
    }

    // 3. Discovery and quote.
    const d = await gateway.invoke("discover_services", {
      capability: template.capability,
      profile: template.profile,
    });
    if (!d.ok) return blocked("discovery", d);
    const best = (d.data as { services: { serviceVersionId: string }[] }).services[0];
    if (!best) return blocked("discovery", { code: "NO_ELIGIBLE_SERVICE", reasons: [] });
    const q = await gateway.invoke("get_quote", {
      serviceVersionId: best.serviceVersionId,
      targetId: target.id,
      suiteId,
      maxTotalBaseUnits: budget.toString(),
    });
    if (!q.ok) return blocked("quote", q);
    const quote = q.data as { quoteId: string; jobId: Hex };

    // 4. Independent agreement check, then approval or auto-fund.
    const c = await gateway.invoke("validate_agreement", { quoteId: quote.quoteId });
    if (!c.ok) return blocked("agreement", c);
    const check = c.data as AgreementCheck;
    if (!check.valid)
      return blocked("agreement", { code: "AGREEMENT_INVALID", reasons: check.problems });
    const total = `${formatTokenAmount(BigInt(check.totalBaseUnits), TUSD8_DECIMALS)} tUSD8`;
    if (check.needsHumanApproval) {
      return needsHuman(`approve funding of ${total} for ${template.title} on ${target.name}`, {
        quoteId: quote.quoteId,
        jobId: quote.jobId,
        total,
        check,
      });
    }
    return fundAndTrack(s, quote.quoteId, "policy (within the auto-fund limit)");
  }

  /**
   * Phase 2, after a human approved a quote (e.g. `fedora fund <quoteId>`): re-discover, re-validate the
   * agreement from scratch, fund through the scoped signer, track to the end and report.
   */
  async function fundApproved(quoteId: string, approvedBy: string): Promise<AgentOutcome> {
    const s = session();
    const { gateway, blocked } = s;
    const d = await gateway.invoke("discover_services", {
      capability: "api_validation",
      profile: "api-replay-v1",
    });
    if (!d.ok) return blocked("discovery", d);
    const c = await gateway.invoke("validate_agreement", { quoteId });
    if (!c.ok) return blocked("agreement", c);
    const check = c.data as AgreementCheck;
    if (!check.valid)
      return blocked("agreement", { code: "AGREEMENT_INVALID", reasons: check.problems });
    gateway.approve(quoteId, approvedBy);
    return fundAndTrack(s, quoteId, approvedBy);
  }

  async function fundAndTrack(
    s: ReturnType<typeof session>,
    quoteId: string,
    approvedBy: string,
  ): Promise<AgentOutcome> {
    const { gateway, info, blocked } = s;
    const f = await gateway.invoke("request_funding", { quoteId });
    if (!f.ok) return blocked("funding", f);
    const { jobId } = f.data as { jobId: Hex };

    // Track until final. Deadlines on-chain guarantee a refund even if this loop stops early.
    let job: JobStatus | null = null;
    for (;;) {
      const j = await gateway.invoke("get_job", { jobId });
      if (!j.ok) {
        if (j.error.code === "LIMIT_EXCEEDED") return stopped(info, j.error.reasons ?? [], jobId);
        if (!j.error.retryable) return blocked("tracking", j);
      } else {
        job = j.data as JobStatus;
        if (FINAL.has(job.status)) break;
      }
      await sleep(gateway.limits.pollIntervalMs);
    }

    // Settled: wait (bounded) for the claims to be paid, then read the evidence.
    let receipt: Receipt | null = null;
    for (;;) {
      const r = await gateway.invoke("get_receipt", { jobId });
      if (!r.ok) {
        if (r.error.code === "LIMIT_EXCEEDED") break;
        if (!r.error.retryable) return blocked("receipt", r);
      } else {
        receipt = r.data as Receipt;
        if (receipt.final && receipt.claims.length > 0 && receipt.claims.every((c) => c.paid))
          break;
      }
      await sleep(gateway.limits.pollIntervalMs);
    }
    if (!receipt) return stopped(info, ["PER_TOOL:get_receipt"], jobId);

    let evidence: VerifiedEvidence | null = null;
    if (receipt.evidence.availability === "AVAILABLE") {
      const e = await gateway.invoke("get_evidence", { jobId });
      if (!e.ok) return blocked("evidence", e);
      evidence = e.data as VerifiedEvidence;
    }
    return {
      ...info,
      status: "COMPLETED",
      report: buildReport({
        runId: info.runId,
        receipt,
        evidence,
        planner: info.planner,
        approvedBy,
        log: gateway.log,
      }),
    };
  }

  return { run, fundApproved, planner };
}

function stopped(info: RunInfo, reasons: string[], jobId: Hex): AgentOutcome {
  return {
    ...info,
    status: "LIMIT_REACHED",
    reasons,
    jobId,
    note: "The agent stopped tracking. The job continues on-chain; its deadlines guarantee settlement or a full refund. Use `fedora receipt` later.",
  };
}

/** Exact match only: ID, name (case-insensitive) or base URL. Never a fuzzy or partial match. */
export function resolveTarget(targets: Target[], ref: string): Target | undefined {
  const r = ref.trim();
  const url = r.toLowerCase().replace(/\/+$/, "");
  return (
    targets.find((t) => t.id === r) ??
    targets.find((t) => t.name.toLowerCase() === r.toLowerCase()) ??
    targets.find((t) => t.baseUrl.toLowerCase().replace(/\/+$/, "") === url)
  );
}
