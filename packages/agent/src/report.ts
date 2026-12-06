import type { Receipt } from "@fedora/buyer-sdk";
import { canonicalize } from "@fedora/domain";
import type { ToolCallLog, VerifiedEvidence } from "./gateway.ts";
import type { PlannerUsage } from "./planner.ts";

/**
 * The agent's report (PRD §15 AI-T06, §17). Three questions, answered separately and only from the
 * receipt and hash-verified evidence:
 *   executionValidity    did the provider deliver the agreed work, and did it reproduce under replay?
 *   applicationFindings  what did the tests find in the customer's application?
 *   payment              who was paid what, with which transactions?
 * A valid delivery that found defects is ACCEPT + DEFECT_FOUND, never "failed". It is not a security
 * certificate, and the agent's planner had no say in any of these values.
 */
export interface AgentReport {
  type: "fedora.agent-report";
  schemaVersion: "1.0";
  runId: string;
  jobId: string;
  quoteId: string;
  final: boolean;
  executionValidity: {
    verdict: "ACCEPT" | "REJECT" | null;
    reasonCode: string | null;
    meaning: string;
    evaluator: string;
    profile: string;
    evidenceHash: string | null;
    evidenceFiles: { name: string; sha256: string; verifiedByAgent: boolean }[];
  };
  applicationFindings: {
    subjectOutcome: string;
    source: { file: "results.json"; sha256: string } | null;
    counts: { executed: number; passed: number; failed: number; errors: number } | null;
    failing: { testId: string; path: string; outcome: "FAIL" | "ERROR"; status: number | null }[];
    note: string;
  };
  payment: {
    state: "PENDING" | "PAID" | "REJECTED_REFUNDED" | "REFUNDED";
    total: string;
    claims: {
      role: string;
      amount: string;
      paid: boolean;
      claimTx: string | null;
      explorerUrl: string | null;
    }[];
    fundingTx: string | null;
    settlementTx: string | null;
    disclosure: string;
  };
  limitations: string[];
  run: {
    planner: { name: string; model: string | null; usage: PlannerUsage[] };
    approvedBy: string;
    toolCalls: number;
    log: ToolCallLog[];
  };
}

export function buildReport(input: {
  runId: string;
  receipt: Receipt;
  evidence: VerifiedEvidence | null;
  planner: { name: string; model: string | null; usage: PlannerUsage[] };
  approvedBy: string;
  log: ToolCallLog[];
}): AgentReport {
  const r = input.receipt;
  const results = input.evidence?.results ?? null;
  const obs = results?.observations ?? [];
  const counts = results
    ? {
        executed: obs.length,
        passed: obs.filter((o) => o.outcome === "PASS").length,
        failed: obs.filter((o) => o.outcome === "FAIL").length,
        errors: obs.filter((o) => o.outcome === "ERROR").length,
      }
    : null;
  const path = r.outcome.settlementPath;
  const unit = (a: { display: string }) => `${a.display} ${r.chain.tokenSymbol}`;
  return {
    type: "fedora.agent-report",
    schemaVersion: "1.0",
    runId: input.runId,
    jobId: r.jobId,
    quoteId: r.quoteId,
    final: r.final,
    executionValidity: {
      verdict: r.outcome.deliveryVerdict,
      reasonCode: r.outcome.reasonCode,
      meaning: r.outcome.meaning,
      evaluator: r.outcome.evaluator,
      // v1 receipts name the profile id; v2 receipts the exact version (shown as id@version).
      profile:
        typeof r.outcome.profile === "string"
          ? r.outcome.profile
          : `${r.outcome.profile.id}@${r.outcome.profile.version}`,
      evidenceHash: (r.commitments.evidenceHash as string | null) ?? null,
      evidenceFiles: r.evidence.files.map((f) => ({
        name: f.name,
        sha256: f.sha256,
        verifiedByAgent: input.evidence?.files.find((e) => e.name === f.name)?.verified ?? false,
      })),
    },
    applicationFindings: {
      subjectOutcome:
        typeof r.outcome.subjectOutcome === "string"
          ? r.outcome.subjectOutcome
          : canonicalize(r.outcome.subjectOutcome),
      source: results ? { file: "results.json", sha256: results.sha256 } : null,
      counts,
      failing: obs
        .filter((o): o is typeof o & { outcome: "FAIL" | "ERROR" } => o.outcome !== "PASS")
        .map((o) => ({ testId: o.testId, path: o.path, outcome: o.outcome, status: o.status })),
      note:
        r.outcome.deliveryVerdict === "ACCEPT"
          ? "Findings come from the provider's evidence, which the evaluator reproduced. They cover only the agreed suite against the approved revision."
          : "No accepted delivery: there are no reproduced findings to report.",
    },
    payment: {
      state:
        path === "ACCEPTED"
          ? "PAID"
          : path === "REJECTED"
            ? "REJECTED_REFUNDED"
            : path === "EXPIRED"
              ? "REFUNDED"
              : "PENDING",
      total: unit(r.fees.total),
      claims: r.claims.map((c) => ({
        role: c.role,
        amount: unit(c.allocated),
        paid: c.paid,
        claimTx: c.claimTx,
        explorerUrl: c.explorerUrl,
      })),
      fundingTx: r.transactions.funding?.txHash ?? null,
      settlementTx: r.transactions.settlement?.txHash ?? null,
      disclosure: r.fees.disclosure,
    },
    limitations: r.limitations,
    run: {
      planner: input.planner,
      approvedBy: input.approvedBy,
      toolCalls: input.log.length,
      log: input.log,
    },
  };
}
