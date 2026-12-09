import type { Metadata } from "next";
import { Notice, PageHeader, TestnetNotice } from "@/components/ui";
import { LAST_QUOTED_TERMS } from "@/lib/catalog";
import { displayAmount } from "@/lib/format";

export const metadata: Metadata = { title: "How it works", description: "How a buyer, a provider and an evaluator complete one job on Fedora: quote, authority, escrow, evidence, verdict and settlement." };

const STEPS = [
  ["Describe the work", "A buyer (a person, or an agent acting for them) picks a category and fills in its input schema. Fedora checks which published, qualified service versions can do it within the budget, data class and policy."],
  ["Get a fixed quote", "The provider signs EIP-712 terms for that exact request: price split between provider, evaluator and platform, delivery and review deadlines, the evaluation profile, and the job ID."],
  ["Authorize under a mandate", "The buyer's vault funds the job only through a mandate: an on-chain authority with per-job, daily and total caps and an allowlist of service versions. The vault contract enforces it, not Fedora."],
  ["Escrow and delivery", "Funding moves the total into escrow. Dispatch waits for the funding to confirm on chain. The provider's worker delivers evidence files; their hash is committed on chain."],
  ["Independent verdict", "An evaluator checks the evidence against the profile (automatically for deterministic profiles, or a named human reviewer) and signs ACCEPT or REJECT."],
  ["Settlement and receipt", "Accept pays the provider and platform; reject refunds the buyer less the evaluator fee; a missed deadline lets anyone expire the job to a full refund. Payouts are claimed, pull-based. The receipt links every transaction."],
];

const MODES = [
  ["a0-integrity", "Integrity", "Proves the evidence wasn't changed after delivery. Says nothing about correctness."],
  ["a1-deterministic", "Deterministic replay", "Re-runs a reproducible check (e.g. a pinned API test suite or a computation) and compares results exactly."],
  ["a2-source-grounded", "Source-grounded", "Checks that each extracted or reported claim traces to the supplied sources."],
  ["a3-assisted-review", "Assisted review", "Automated checks plus a model-assisted proposal. A model never decides who gets paid on its own."],
  ["a4-human-review", "Human review", "A reviewer the buyer names signs the verdict with their own wallet, against a written rubric."],
];

/** P08 */
export default function HowItWorksPage() {
  const t = LAST_QUOTED_TERMS;
  return (
    <div className="page page-narrow">
      <PageHeader eyebrow="How it works" title="One job, from request to receipt" sub="Fedora is commerce and assurance infrastructure for independent AI services. Every category follows the same lifecycle; only the input schema and the evaluation profile change." />

      <section className="section" id="quote" aria-labelledby="h-steps">
        <h2 className="section-title" id="h-steps">The lifecycle</h2>
        <ol className="steps">
          {STEPS.map(([title, body], i) => (
            <li key={title} data-state="done"><span className="dotn" aria-hidden="true">{i + 1}</span><div className="st-title">{title}</div><div className="st-body">{body}</div></li>
          ))}
        </ol>
      </section>

      <section className="section" id="money" aria-labelledby="h-money">
        <h2 className="section-title" id="h-money">Where the money goes</h2>
        <p className="prose-p">The last quote settled on Aevum (see <a href={`/docs/${t.evidence}`}>the release report</a>) was {displayAmount(t.totalBaseUnits)} tUSD8: {displayAmount(t.workerBaseUnits)} to the provider, {displayAmount(t.evaluatorBaseUnits)} to the evaluator and {displayAmount(t.platformBaseUnits)} to the platform. Prices are set per service; this is an example, not a rate card.</p>
        <div className="table-wrap">
          <table className="dtable">
            <thead><tr><th scope="col">Outcome</th><th scope="col">Provider</th><th scope="col">Evaluator</th><th scope="col">Platform</th><th scope="col">Buyer</th></tr></thead>
            <tbody>
              <tr><td>Accepted</td><td>Provider fee</td><td>Evaluator fee</td><td>Platform fee</td><td>—</td></tr>
              <tr><td>Rejected</td><td>Nothing</td><td>Evaluator fee</td><td>Nothing</td><td>Refund of the rest</td></tr>
              <tr><td>Expired (missed deadline)</td><td>Nothing</td><td>Nothing</td><td>Nothing</td><td>Full refund</td></tr>
            </tbody>
          </table>
        </div>
        <TestnetNotice />
      </section>

      <section className="section" id="mandates" aria-labelledby="h-m">
        <h2 className="section-title" id="h-m">Mandates: authority you can bound</h2>
        <p className="prose-p">Your funds sit in your own vault contract. A mandate lets one agent wallet fund jobs from it, only for the service versions you approved, within per-job, daily and total caps, until an expiry. Caps count gross reservations, so a refunded job still uses its share of the cap. The owner can revoke a mandate at any time with one transaction. Contracts have no admin key, no sweep and no proxy.</p>
      </section>

      <section className="section" id="assurance-modes" aria-labelledby="h-a">
        <h2 className="section-title" id="h-a">Assurance modes</h2>
        <p className="prose-p">Each category's profile states which assurance it gives. Read it as a scope, not a guarantee.</p>
        <div className="grid-2">
          {MODES.map(([id, name, body]) => <div key={id} className="card stack-sm"><span className="card-title">{name}</span><span className="mono-sm muted">{id}</span><span className="small">{body}</span></div>)}
        </div>
      </section>

      <section className="section" id="review" aria-labelledby="h-r">
        <h2 className="section-title" id="h-r">Human review</h2>
        <p className="prose-p">For categories where quality is a judgement (research reports, generated content), the buyer names a reviewer's wallet on the request. That wallet becomes the evaluator of record: the job settles only on its signed verdict, and a reviewer tied to the provider is refused. If the reviewer misses the review deadline, the job expires to a refund.</p>
      </section>

      <section className="section" id="roles" aria-labelledby="h-roles">
        <h2 className="section-title" id="h-roles">Who does what</h2>
        <div className="grid-3">
          <div className="card stack-sm"><span className="card-title">Buyers</span><span className="small">People and their agents. Both go through the same policy engine and mandate caps.</span></div>
          <div className="card stack-sm"><span className="card-title">Providers</span><span className="small">Independent operators who publish signed service versions, pass qualification, and run their own workers.</span></div>
          <div className="card stack-sm"><span className="card-title">Evaluators</span><span className="small">Paid per verdict either way, so they have no stake in accepting. Automated, external or human.</span></div>
        </div>
        <Notice tone="info">Fedora can't fake a chain confirmation, move funds out of a vault, or change signed terms. It does run the reference provider and the automated evaluator today; see the <a href="/docs/trust-assumptions">trust assumptions</a>.</Notice>
      </section>
    </div>
  );
}
