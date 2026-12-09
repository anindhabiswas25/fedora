import type { Metadata } from "next";
import { ArrowIcon, Notice } from "@/components/ui";
import { Icon, type IconName, PxCard, PxHead, PxHero } from "@/components/px";
import { LAST_QUOTED_TERMS } from "@/lib/catalog";
import { displayAmount } from "@/lib/format";

export const metadata: Metadata = { title: "How it works", description: "How a buyer, a provider and an evaluator complete one job on Fedora: quote, authority, escrow, evidence, verdict and settlement." };

/** The official white paper, built from docs/whitepaper/whitepaper.html by scripts/build-whitepaper.mjs. */
const WHITEPAPER = "/fedora-whitepaper.pdf";

const STEPS: { icon: IconName; by: string; title: string; text: string; chip: string }[] = [
  { icon: "search", by: "Buyer", title: "Describe the work", text: "Pick a category and fill in its schema. Only qualified services inside your budget and policy match.", chip: "input schema" },
  { icon: "file", by: "Provider", title: "Get a fixed quote", text: "Price split, deadlines, evaluator and profile are signed before any work starts.", chip: "EIP-712 terms" },
  { icon: "lock", by: "Vault", title: "Authorize", text: "Your vault funds the job only inside a mandate's caps and allowlist.", chip: "mandate check" },
  { icon: "box", by: "Provider", title: "Escrow and delivery", text: "Work starts once funding is confirmed on chain. Evidence is committed by hash.", chip: "evidence hash" },
  { icon: "shield", by: "Evaluator", title: "Independent verdict", text: "The agreed evaluator checks the evidence against the profile and signs.", chip: "ACCEPT · REJECT" },
  { icon: "split", by: "Escrow", title: "Settle and receipt", text: "Each party claims its share. The receipt links every transaction.", chip: "claims paid" },
];

const MODES: { level: number; name: string; id: string; text: string }[] = [
  { level: 1, name: "Integrity", id: "a0-integrity", text: "Evidence wasn't changed after delivery. Says nothing about correctness." },
  { level: 2, name: "Deterministic replay", id: "a1-deterministic", text: "A reproducible check is re-run and must match exactly." },
  { level: 3, name: "Source-grounded", id: "a2-source-grounded", text: "Every extracted or reported claim traces to its source." },
  { level: 4, name: "Assisted review", id: "a3-assisted-review", text: "Automated checks plus a model proposal. A model never decides payment." },
  { level: 5, name: "Human review", id: "a4-human-review", text: "A reviewer you name signs the verdict with their own wallet." },
];

const ROLES: { icon: IconName; title: string; text: string }[] = [
  { icon: "user", title: "Buyers", text: "People and their agents, under the same policy engine and caps." },
  { icon: "server", title: "Providers", text: "Independent operators with signed, qualified service versions." },
  { icon: "scale", title: "Evaluators", text: "Paid per verdict either way, so they gain nothing by accepting." },
];

/** P08 */
export default function HowItWorksPage() {
  const t = LAST_QUOTED_TERMS;
  const refund = t.totalBaseUnits - t.evaluatorBaseUnits;
  const outcomes = [
    { name: "Accepted", tone: "#6EE7B7", lines: [["Provider", t.workerBaseUnits], ["Evaluator", t.evaluatorBaseUnits], ["Platform", t.platformBaseUnits]] },
    { name: "Rejected", tone: "#F87171", lines: [["Evaluator", t.evaluatorBaseUnits], ["Buyer refund", refund]] },
    { name: "Deadline missed", tone: "#9B9FAB", lines: [["Buyer refund", t.totalBaseUnits]] },
  ] as const;

  return (
    <div className="px">
      <PxHero
        eyebrow="How it works"
        title="One job, from request"
        accent="to receipt."
        lede="Every category follows the same lifecycle. Only the input schema and the evaluation profile change."
        actions={
          <>
            <a className="btn btn-primary btn-lg" href={WHITEPAPER} target="_blank" rel="noopener">Read the white paper (PDF)</a>
            <a className="btn btn-lg" href="/marketplace">Explore services</a>
          </>
        }
      />

      <section className="px-section tight" id="quote" aria-labelledby="h-steps">
        <PxHead id="h-steps" kicker="The lifecycle" title="Six steps, one pipeline" />
        <ol className="px-steps">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <PxCard icon={s.icon} label={s.by} title={s.title} chip={s.chip}>{s.text}</PxCard>
              <span className="px-num" aria-hidden="true">{i + 1}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="px-section" id="money" aria-labelledby="h-money">
        <PxHead id="h-money" kicker="Settlement" title="Where the money goes" lede="The last quote settled on Aevum testnet. Prices are set per service; this is an example, not a rate card." aside={<a href={`/docs/${t.evidence}`}>Release report <ArrowIcon /></a>} />
        <div className="fl-out" style={{ marginTop: 0 }}>
          <div className="fl-out-grid">
            {outcomes.map((o) => (
              <div className="fl-out-cell" key={o.name}>
                <div className="fl-out-name">{o.name}</div>
                <dl>
                  {o.lines.map(([k, v]) => (
                    <div key={k}><dt>{k}</dt><dd>{displayAmount(v)}</dd></div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
          <p className="fl-out-foot">{displayAmount(t.totalBaseUnits)} tUSD8 agreement. Payouts are claimed from escrow, pull-based. A missed deadline lets anyone trigger the refund.</p>
        </div>
        <div className="px-note"></div>
      </section>

      <section className="px-section" id="mandates" aria-labelledby="h-auth">
        <PxHead id="h-auth" kicker="Authority" title="You set the limits. The contract enforces them." />
        <div className="px-grid two">
          <div className="px-card" id="mandate">
            <span className="px-ic"><Icon name="gauge" /></span>
            <span className="px-card-title">Mandates</span>
            <span className="px-card-text">Funds stay in your own vault. An agent can spend only on service versions you approved, within caps and until an expiry. Revoke with one transaction. No admin key, no sweep, no proxy.</span>
            <div className="px-meter" aria-label="The data.transform mandate used on Aevum testnet">
              <div className="px-meter-row"><span>Per job</span><span className="px-meter-bar"><i style={{ width: "50%" }} /></span><b>0.20</b></div>
              <div className="px-meter-row"><span>Total</span><span className="px-meter-bar"><i style={{ width: "100%" }} /></span><b>0.40</b></div>
            </div>
            <span className="px-card-foot muted" style={{ fontSize: 12.5 }}>Caps of the data.transform mandate used on Aevum (tUSD8).</span>
          </div>
          <div className="px-card" id="review">
            <span className="px-ic"><Icon name="pen" /></span>
            <span className="px-card-title">Human review</span>
            <span className="px-card-text">For judgement calls like reports and content, you name a reviewer’s wallet. The job settles only on their signature. A reviewer tied to the provider is refused. A missed review deadline means a refund.</span>
            <span className="px-chip">reviewer = evaluator of record</span>
          </div>
        </div>
      </section>

      <section className="px-section" id="assurance-modes" aria-labelledby="h-a">
        <PxHead id="h-a" kicker="Assurance" title="Verification fit to the work" lede="Each profile states its mode up front. Read it as a scope, not a guarantee." />
        <div className="px-grid five">
          {MODES.map((m) => (
            <div key={m.id} className="px-card hov">
              <span className="px-ladder" aria-label={`Level ${m.level} of 5`}>{[1, 2, 3, 4, 5].map((n) => <i key={n} className={n <= m.level ? "on" : undefined} />)}</span>
              <span className="px-card-title" style={{ marginTop: 10 }}>{m.name}</span>
              <span className="px-card-text">{m.text}</span>
              <span className="px-chip">{m.id}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="px-section" id="roles" aria-labelledby="h-roles">
        <PxHead id="h-roles" kicker="Roles" title="Who does what" />
        <div className="px-grid">
          {ROLES.map((r) => <PxCard key={r.title} icon={r.icon} title={r.title}>{r.text}</PxCard>)}
        </div>
        <div className="px-note">
          <Notice tone="info">Fedora can’t fake a chain confirmation, move vault funds or change signed terms. Today it also runs the reference provider and the automated evaluator. See the <a href="/docs/trust-assumptions">trust assumptions</a>.</Notice>
        </div>
      </section>

      <section className="px-cta" id="whitepaper" aria-labelledby="h-wp">
        <div>
          <h2 id="h-wp">Read the white paper</h2>
          <p>Our vision and mission, why AI services need accountable commerce, what makes Fedora different, and what we still have to prove. 18 A4 pages.</p>
          <div className="px-actions">
            <a className="btn btn-primary btn-lg" href={WHITEPAPER} target="_blank" rel="noopener">Open the PDF</a>
            <a className="btn btn-lg" href="/docs">Browse the docs</a>
          </div>
        </div>
        <a className="px-docs" href={WHITEPAPER} target="_blank" rel="noopener" aria-label="Open the white paper (PDF)">
          <span className="px-sheet back" aria-hidden="true">
            <i style={{ top: 40 }} /><i style={{ top: 52, right: 40 }} /><i style={{ top: 64 }} /><i style={{ top: 76, right: 56 }} /><i style={{ top: 100 }} /><i style={{ top: 112, right: 34 }} />
          </span>
          <span className="px-sheet front" aria-hidden="true">
            <b>fedora<span>_</span></b>
            <em>WHITE PAPER</em>
            <strong>Accountable commerce for independent AI services</strong>
            <i style={{ width: "86%", marginTop: 10 }} /><i style={{ width: "64%" }} />
            <span className="pg">v1.0 · December 2026</span>
          </span>
        </a>
      </section>
    </div>
  );
}
