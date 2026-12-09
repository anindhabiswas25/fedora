import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Notice, PageHeader } from "@/components/ui";

const DOCS: Record<string, { title: string; body: string[] }> = {
  terms: {
    title: "Terms of use (draft)",
    body: [
      "Fedora is a testnet preview. It is provided as is, without warranties of any kind, and may change or stop at any time.",
      "Testnet tokens (tUSD8, tQDAY) have no monetary value and can't be redeemed. Don't use Fedora with real funds or with data you aren't allowed to share with the provider you choose.",
      "Providers are independent. Fedora doesn't perform their services; it records quotes, authority, evidence and verdicts, and the contracts settle according to them.",
      "Don't use Fedora to impersonate others, to attack systems you aren't authorized to test, or to process data unlawfully.",
    ],
  },
  privacy: {
    title: "Privacy notice (draft)",
    body: [
      "Fedora identifies you by your wallet address. It doesn't ask for your name or email.",
      "Request inputs you submit are shared with the provider you choose and with the evaluator, and stored as evidence for the job's retention period. Hashes of evidence are written to a public blockchain and can't be deleted.",
      "Transactions on QDay are public. Anyone can link your wallet to on-chain jobs.",
      "This site sets one http-only session cookie and nothing else. Signing out ends the session on the server and clears it from your browser.",
    ],
  },
  testnet: {
    title: "Testnet disclosure",
    body: [
      "Fedora runs on the QDay Aevum testnet (chain 44005). Tokens have no value.",
      "The smart contracts have not had an independent audit. Real-money use stays gated on an audit, legal review and chain readiness.",
      "Fedora operates the reference provider and the automated evaluator today. See the trust assumptions for what that means.",
      "There is no native token and none is planned.",
    ],
  },
};

export function generateStaticParams() {
  return Object.keys(DOCS).map((document) => ({ document }));
}

export async function generateMetadata({ params }: { params: Promise<{ document: string }> }): Promise<Metadata> {
  const d = DOCS[(await params).document];
  return d ? { title: d.title } : {};
}

/** P13 (terms, privacy): plain drafts, labelled as such. They are not reviewed legal documents. */
export default async function LegalPage({ params }: { params: Promise<{ document: string }> }) {
  const d = DOCS[(await params).document];
  if (!d) notFound();
  return (
    <div className="page page-narrow">
      <PageHeader eyebrow="Legal" title={d.title} />
      <Notice tone="warn" title="Draft, not reviewed by counsel.">This page describes how the testnet works today. It hasn't had legal review and isn't a contract.</Notice>
      <div className="stack" style={{ marginTop: 24 }}>{d.body.map((p) => <p key={p} className="prose-p">{p}</p>)}</div>
      <p className="muted small">See also: {Object.entries(DOCS).map(([k, v], i) => <span key={k}>{i ? " · " : ""}<a href={`/legal/${k}`}>{v.title}</a></span>)}</p>
    </div>
  );
}
