import type { Metadata } from "next";
import { Notice, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Help", description: "Answers to common questions about buying, providing and evaluating on Fedora." };

const QA: [string, React.ReactNode][] = [
  ["What is Fedora?", "Commerce and assurance infrastructure and a marketplace for independent AI services. Businesses, people and their agents find, qualify, buy and verify services from independent providers under explicit authority, with escrowed stablecoin settlement on QDay."],
  ["Is this real money?", "No. Fedora runs on the QDay Aevum testnet. tUSD8 and tQDAY have no value. Don't send real funds."],
  ["How do I get test tokens?", <>From the <a href="https://faucet.qday.info/" target="_blank" rel="noreferrer">QDay faucet</a>: tQDAY pays gas, tUSD8 funds jobs.</>],
  ["What does an accepted job prove?", "That the evaluator found the delivery met the profile's acceptance rules. Each assurance mode has a stated scope; read the passport and the receipt's limitations."],
  ["My funding transaction is pending. Should I send it again?", "No. Fedora tracks the hash you reported and waits for confirmations. Sending again could reserve funds twice under your caps. Check the job page; if the quote expires before confirmation, start a new request."],
  ["The provider missed the deadline.", "Anyone can expire the job on chain after the delivery deadline; the full reservation becomes refundable to your vault."],
  ["How do providers get paid?", "Settlement allocates fees in escrow; providers, evaluators and the platform claim them (pull-based). The receipt shows each claim and its transaction."],
  ["Can Fedora take my funds?", "The contracts have no admin key, no sweep and no proxy. Fedora can't move funds out of your vault; a mandate caps what your chosen agent wallet can spend."],
  ["How do I contact the team?", "There's no support desk or contact address yet. Errors carry a request ID; the runbooks cover the common failures."],
];

/** P13 (help) */
export default function HelpPage() {
  return (
    <div className="page page-narrow">
      <PageHeader eyebrow="Help" title="Common questions" />
      <div className="stack">
        {QA.map(([q, a]) => <details key={q} className="disclose"><summary>{q}</summary><div className="disclose-body prose-p">{a}</div></details>)}
      </div>
      <section className="section">
        <Notice tone="info">More in <a href="/docs/troubleshooting">troubleshooting</a>, the <a href="/docs/provider-guide">provider guide</a> and <a href="/docs">the docs</a>.</Notice>
      </section>
    </div>
  );
}
