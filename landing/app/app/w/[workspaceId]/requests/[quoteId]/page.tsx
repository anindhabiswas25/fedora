"use client";

import { use, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ActionResult, ApiView, RawRecord, TxRunner } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Amount, Crumbs, Hash, KV, Notice, PageHeader, StatusBadge, TestnetNotice } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { relative, shortHash, utc } from "@/lib/format";
import type { TxRequest } from "@/lib/wallet";

interface QuoteV2 {
  quoteId: string;
  status: "PENDING_SIGNATURE" | "SIGNED" | "DECLINED" | "EXPIRED";
  serviceVersionId: string;
  jobId: string;
  categoryId: string;
  capability: string;
  profile: { id: string; version: string; hash: string };
  agreement: Record<string, unknown> & { chainId?: number; vault?: string; mandateId?: string; provider?: string; evaluator?: string; platform?: string };
  termsHash: string;
  signature: string | null;
  totals: { provider: string; evaluator: string; platform: string; total: string };
  quoteExpiry: number;
  deliveryDeadline: number;
  reviewDeadline: number;
  assuranceLimitations: string[];
  createdAt: string;
}
interface Prepared {
  quoteId: string;
  jobId: string;
  allowedSenders: string[];
  transaction: TxRequest;
  quoteExpiry: number;
}

/** The checks the CLI runs before funding (packages/agent preparedMismatch), minus calldata decoding. */
function mismatches(q: QuoteV2, p: Prepared): string[] {
  const out: string[] = [];
  const a = q.agreement;
  if (p.jobId.toLowerCase() !== q.jobId.toLowerCase()) out.push("job ID");
  if (typeof a.chainId === "number" && p.transaction.chainId !== a.chainId) out.push("chain");
  if (typeof a.vault === "string" && p.transaction.to.toLowerCase() !== a.vault.toLowerCase()) out.push("destination (should be your vault)");
  if (p.transaction.value !== "0") out.push("native value");
  return out;
}

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** B03 + B04: understand the exact commitment, then authorize it. One page, so the terms stay in view while signing. */
export default function QuotePage({ params }: { params: Promise<{ quoteId: string }> }) {
  const { quoteId } = use(params);
  const { org, base, ws } = useWorkspace();
  const router = useRouter();
  const [pending, setPending] = useState(true);
  const q = useApi<QuoteV2>(`/v2/quotes/${encodeURIComponent(quoteId)}`, org, pending ? 3000 : undefined);
  const [prep, setPrep] = useState<Prepared | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const prepKey = useRef(newIdempotencyKey());
  const now = useNow();

  useEffect(() => {
    if (q.data && q.data.status !== "PENDING_SIGNATURE") setPending(false);
  }, [q.data]);

  async function prepare(quote: QuoteV2) {
    setBusy(true);
    setError(null);
    try {
      const mandateId = quote.agreement.mandateId;
      if (typeof mandateId !== "string") throw new Error("The quote's agreement names no mandate; it can't be funded.");
      setPrep(await api<Prepared>("/v2/jobs/prepare", { method: "POST", body: { quoteId: quote.quoteId, mandateId }, org, idempotencyKey: prepKey.current }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function reportFunding(jobId: string, txHash: string) {
    // The API records the hash and waits for confirmations on chain; reporting it never marks the job funded.
    await api(`/v2/jobs/${jobId}/fund`, { method: "POST", body: { txHash }, org, idempotencyKey: `fund-${jobId}-${txHash}` });
    router.push(`${base}/jobs/${jobId}`);
  }

  return (
    <div>
      <Crumbs items={[{ href: `${base}/overview`, label: "Workspace" }, { href: `${base}/requests`, label: "Quotes" }, { label: shortHash(quoteId, 8, 4) }]} />
      <ApiView s={q} what="this quote">
        {(quote) => {
          const expiresIn = quote.quoteExpiry * 1000 - now;
          const expired = quote.status === "EXPIRED" || expiresIn <= 0;
          const bad = prep ? mismatches(quote, prep) : [];
          const canFund = ws.kind === "customer";
          return (
            <>
              <PageHeader
                eyebrow={<span className="mono-sm">{quote.categoryId} · {quote.capability}</span>}
                title={quote.status === "PENDING_SIGNATURE" ? "Waiting for the provider's quote" : "Quote and terms"}
                sub={quote.status === "PENDING_SIGNATURE" ? "The provider signs fixed terms for your exact request. This page updates on its own." : "Read the exact commitment. Funding reserves the total from your vault under your mandate; how it is paid out depends only on the verdict."}
                actions={<StatusBadge status={expired && quote.status === "SIGNED" ? "EXPIRED" : quote.status} />}
              />
              <div className="split">
                <div className="stack" style={{ minWidth: 0 }}>
                  {quote.status === "PENDING_SIGNATURE" && (
                    <Notice tone="info" title="Nothing is reserved yet.">The provider has until the quote expiry to sign. If it declines or lets the quote expire, start a new request; no funds move.</Notice>
                  )}
                  {quote.status === "DECLINED" && <Notice tone="warn" title="The provider declined this quote.">No funds were reserved. Start a new request, or pick another service.</Notice>}
                  {expired && quote.status !== "DECLINED" && (
                    <Notice tone="warn" title="The quote expired.">Its terms can no longer be funded. Request a fresh quote; review it again before authorizing. <a href={`${base}/request/new?category=${quote.categoryId}`} style={{ color: "var(--emerald-300)" }}>New request</a></Notice>
                  )}

                  <section className="card stack" aria-labelledby="fees">
                    <h2 className="h3" id="fees">What you pay</h2>
                    <div className="table-wrap" style={{ background: "transparent" }}>
                      <table className="dtable">
                        <thead><tr><th scope="col">Goes to</th><th scope="col">When</th><th scope="col" className="num">Amount</th></tr></thead>
                        <tbody>
                          <tr><td>Provider</td><td className="muted">Only if delivery is accepted</td><td className="num"><Amount baseUnits={quote.totals.provider} /></td></tr>
                          <tr><td>Evaluator</td><td className="muted">For a verdict, accepted or rejected</td><td className="num"><Amount baseUnits={quote.totals.evaluator} /></td></tr>
                          <tr><td>Platform</td><td className="muted">Only if delivery is accepted</td><td className="num"><Amount baseUnits={quote.totals.platform} /></td></tr>
                          <tr><td><strong>Reserved from your vault</strong></td><td className="muted">At funding</td><td className="num"><strong><Amount baseUnits={quote.totals.total} /></strong></td></tr>
                        </tbody>
                      </table>
                    </div>
                    <p className="muted small" style={{ margin: 0 }}>If delivery is rejected, the evaluator fee is paid and the rest returns to your vault. If the provider misses the delivery deadline, the job can be expired and the full amount returns. Gas for your funding transaction is paid in tQDAY by your wallet and is separate from these amounts. The mandate counts the gross reservation against its caps even when refunded.</p>
                  </section>

                  <section className="card stack" aria-labelledby="terms">
                    <h2 className="h3" id="terms">Terms</h2>
                    <KV rows={[
                      ["Service version", <span key="s" className="mono-sm">{quote.serviceVersionId}</span>],
                      ["Evaluation", <span key="p" className="mono-sm">{quote.profile.id}@{quote.profile.version}</span>],
                      ["Quote expires", <span key="e">{utc(quote.quoteExpiry)} ({expired ? "expired" : relative(quote.quoteExpiry, now)})</span>],
                      ["Delivery by", utc(quote.deliveryDeadline)],
                      ["Review by", utc(quote.reviewDeadline)],
                      ["Provider payout", <Hash key="pp" value={quote.agreement.provider as string | undefined} />],
                      ["Evaluator", <Hash key="ev" value={quote.agreement.evaluator as string | undefined} />],
                      ["Vault", <Hash key="v" value={quote.agreement.vault} />],
                      ["Mandate", <Hash key="m" value={quote.agreement.mandateId} />],
                      ["Terms hash", <Hash key="t" value={quote.termsHash} />],
                      ["Provider signature", quote.signature ? <Hash key="sig" value={quote.signature} /> : "Not yet signed"],
                    ]} />
                    {quote.assuranceLimitations.length > 0 && (
                      <div>
                        <div className="label" style={{ fontSize: 13, fontWeight: 500, marginBottom: 6 }}>What this assurance does not cover</div>
                        <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>{quote.assuranceLimitations.map((l) => <li key={l}>{l}</li>)}</ul>
                      </div>
                    )}
                  </section>
                  <RawRecord value={quote} label="Full agreement (technical)" />
                </div>

                <aside className="sticky-side stack" aria-label="Authorize">
                  <div className="card stack">
                    <h2 className="h3">Authorize and reserve</h2>
                    {!canFund ? (
                      <p className="muted small">Funding happens in a customer workspace. This is a {ws.kind} workspace.</p>
                    ) : quote.status !== "SIGNED" || expired ? (
                      <p className="muted small">Available once the provider has signed and while the quote is valid.</p>
                    ) : !prep ? (
                      <>
                        <label className="checkbox">
                          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
                          <span>I've read the terms. Reserve <Amount baseUnits={quote.totals.total} /> from my vault for this job.</span>
                        </label>
                        <ActionResult error={error} />
                        <button type="button" className="btn btn-primary" disabled={!agree || busy} onClick={() => void prepare(quote)}>
                          {busy ? "Preparing…" : "Prepare the funding transaction"}
                        </button>
                        <p className="muted small" style={{ margin: 0 }}>Preparing checks your mandate and policy. It sends nothing on chain.</p>
                      </>
                    ) : bad.length > 0 ? (
                      <Notice tone="bad" title="Not funding: the prepared transaction doesn't match the quote.">Differs in: {bad.join(", ")}. Nothing was sent. Reload the quote and contact support with the quote ID.</Notice>
                    ) : (
                      <>
                        <p className="small" style={{ margin: 0 }}>Your wallet will ask you to send <strong>fundJob</strong> to your vault on chain {prep.transaction.chainId}. Only {prep.allowedSenders.map((a) => shortHash(a)).join(" or ")} can send it (the mandate's agent).</p>
                        <TxRunner txs={[prep.transaction]} from={prep.allowedSenders} onDone={(h) => reportFunding(prep.jobId, h[0] ?? "")} doneLabel="Funding transaction confirmed. Opening the job…" />
                        <p className="muted small" style={{ margin: 0 }}>The job starts only after the API sees the funding confirmed on chain. If you close this page, the job page shows the same state.</p>
                      </>
                    )}
                  </div>
                  <TestnetNotice />
                </aside>
              </div>
            </>
          );
        }}
      </ApiView>
    </div>
  );
}
