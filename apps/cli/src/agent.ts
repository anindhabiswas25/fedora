import { type AgentOutcome, type AgentReport, createAgent } from "@fedora/agent";
import { parseTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import type { Address, Hex } from "viem";
import { fundingSigner } from "./buyer.ts";
import { type Ctx, client, explain, explorerTx, flag, need, UsageError } from "./support.ts";

/**
 * `fedora agent "<request>"` runs the buyer agent with predefined templates (PRD §15). The agent proposes;
 * policy, the API, the scoped signer and the on-chain mandate decide. Above FEDORA_AUTO_FUND_MAX (default 0:
 * every job) it stops and asks a human, who approves with `fedora agent --approve <quoteId> --as <name>`.
 */
export async function agent(ctx: Ctx) {
  const mandateId = need(ctx, "mandate", "FEDORA_MANDATE_ID") as Hex;
  const a = createAgent({
    client: await client(ctx),
    signer: fundingSigner(ctx, mandateId),
    policy: {
      chainId: Number(need(ctx, "chain-id", "CHAIN_ID")),
      vault: need(ctx, "vault", "VAULT_ADDRESS") as Address,
      mandateId,
      maxPerJobBaseUnits: parseTokenAmount(
        need(ctx, "max-per-job", "FEDORA_MAX_PER_JOB"),
        TUSD8_DECIMALS,
      ),
      autoFundMaxBaseUnits: parseTokenAmount(
        flag(ctx, "auto-fund-max", "FEDORA_AUTO_FUND_MAX") ?? "0",
        TUSD8_DECIMALS,
      ),
      ...(ctx.env.FEDORA_EVALUATOR_ADDRESS
        ? { evaluator: ctx.env.FEDORA_EVALUATOR_ADDRESS as Address }
        : {}),
      ...(ctx.env.FEDORA_PLATFORM_ADDRESS
        ? { platform: ctx.env.FEDORA_PLATFORM_ADDRESS as Address }
        : {}),
    },
    limits: { pollIntervalMs: Number(flag(ctx, "poll-ms") ?? 2000) },
  });

  const approve = flag(ctx, "approve");
  let out: AgentOutcome;
  if (approve) {
    out = await a.fundApproved(approve, need(ctx, "as"));
  } else {
    const request = ctx.positionals.join(" ").trim();
    if (!request)
      throw new UsageError('give a request, e.g. fedora agent "validate the staging api"');
    out = await a.run(request);
  }
  if (ctx.json) {
    ctx.io.out(JSON.stringify(out, null, 2));
  } else {
    printOutcome(ctx, out);
  }
  return { COMPLETED: 0, NEEDS_HUMAN: 10, BLOCKED: 3, LIMIT_REACHED: 4 }[out.status];
}

function printOutcome(ctx: Ctx, out: AgentOutcome) {
  const say = (s = "") => ctx.io.out(s);
  say(`Agent run ${out.runId}  ${out.status}`);
  say(
    `  planner ${out.planner.name}${out.planner.model ? ` (${out.planner.model})` : " (templates, no model)"}; ${out.log.length} tool call(s)`,
  );
  switch (out.status) {
    case "BLOCKED":
      say(`  blocked at ${out.stage}: ${out.code}`);
      for (const r of out.reasons) say(`    - ${explain(r)}`);
      say("  Nothing was funded. These limits are enforced outside the planner.");
      return;
    case "NEEDS_HUMAN":
      say(`  ${out.review.reason}`);
      if (out.quote) {
        say(
          `  quote ${out.quote.quoteId} for job ${out.quote.jobId}: ${out.quote.total}; agreement checks passed`,
        );
        say(`  To approve:  fedora agent --approve ${out.quote.quoteId} --as <your name>`);
        say("  Nothing has been funded. The quote expires; ask again if it does.");
      }
      return;
    case "LIMIT_REACHED":
      say(`  stopped: ${out.reasons.join(", ")}`);
      say(`  ${out.note}`);
      if (out.jobId) say(`  fedora receipt --job ${out.jobId}`);
      return;
    case "COMPLETED":
      printReport(ctx, out.report);
  }
}

export function printReport(ctx: Ctx, r: AgentReport) {
  const say = (s = "") => ctx.io.out(s);
  say(`  job ${r.jobId}; approved by ${r.run.approvedBy}`);
  say();
  say("Execution validity: was the agreed work delivered and reproduced?");
  say(
    `  ${r.executionValidity.verdict ?? "no verdict"}${r.executionValidity.reasonCode ? ` (${r.executionValidity.reasonCode})` : ""}: ${r.executionValidity.meaning}`,
  );
  for (const f of r.executionValidity.evidenceFiles) {
    say(
      `  evidence ${f.name} ${f.sha256}${f.verifiedByAgent ? " (hash checked by the agent)" : ""}`,
    );
  }
  say();
  say("Application findings: what the tests found in your application");
  const af = r.applicationFindings;
  say(
    `  ${af.subjectOutcome}${af.counts ? `: ${af.counts.passed}/${af.counts.executed} passed, ${af.counts.failed} failed, ${af.counts.errors} errors` : ""}`,
  );
  for (const f of af.failing)
    say(`    ${f.outcome.padEnd(5)} ${f.testId}  GET ${f.path}  ${f.status ?? "no response"}`);
  say(`  ${af.note}`);
  say();
  say(`Payment: ${r.payment.state}, ${r.payment.total}`);
  for (const c of r.payment.claims)
    say(
      `  ${c.role.padEnd(10)} ${c.amount}  ${c.paid ? "paid" : "owed"}  ${explorerTx(ctx, c.claimTx)}`,
    );
  say(`  funding    ${explorerTx(ctx, r.payment.fundingTx)}`);
  say(`  settlement ${explorerTx(ctx, r.payment.settlementTx)}`);
  say();
  for (const l of r.limitations) say(`Limitation: ${l}`);
}
