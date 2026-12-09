"use client";

import { useState } from "react";
import { ActionButton } from "@/components/app/action";
import { ActionResult, ApiView, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Amount, PageHeader, StateBlock } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { relative, shortHash, utc } from "@/lib/format";
import { connect, ensureChain, signTypedData } from "@/lib/wallet";

interface PQuote {
  quoteId: string; categoryId: string; capability: string; serviceVersionId: string; jobId: string;
  agreement: { provider?: string; chainId?: number } & Record<string, unknown>;
  typedData: unknown; totals: { provider: string; total: string }; quoteExpiry: number; deliveryDeadline: number;
}

function SignRow({ q, org, onDone }: { q: PQuote; org: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function sign() {
    setBusy(true);
    setError(null);
    try {
      const payout = String(q.agreement.provider ?? "");
      const a = await connect();
      if (a.toLowerCase() !== payout.toLowerCase()) throw new Error(`Quotes are signed by the payout address ${shortHash(payout)}; your wallet is on ${shortHash(a)}. Nothing was signed.`);
      if (q.agreement.chainId) await ensureChain(q.agreement.chainId);
      const signature = await signTypedData(a, q.typedData);
      await api(`/v2/quotes/${q.quoteId}/signature`, { method: "POST", org, body: { signature }, idempotencyKey: newIdempotencyKey() });
      onDone();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card stack">
      <div className="row-between">
        <span><span className="mono-sm">{q.categoryId}</span> · {q.capability}</span>
        <span className="small muted">expires {relative(q.quoteExpiry)}</span>
      </div>
      <div className="small">Your fee <Amount baseUnits={q.totals.provider} /> of total <Amount baseUnits={q.totals.total} /> · deliver by {utc(q.deliveryDeadline)}</div>
      <div className="mono-sm muted">{q.quoteId} · {q.serviceVersionId}</div>
      <RawRecord value={q.agreement} label="Agreement you'd sign" />
      <ActionResult error={error} />
      <div className="row">
        <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void sign()}>{busy ? "Waiting for wallet…" : "Sign with payout wallet"}</button>
        <ActionButton path={`/v2/quotes/${q.quoteId}/decline`} org={org} label="Decline" confirm="Decline this quote? The buyer will need a new request." onDone={onDone} />
      </div>
    </div>
  );
}

/** D09 (quotes half): quotes waiting for this provider's EIP-712 signature. A signed quote commits you to its terms. */
export default function ProviderQuotesPage() {
  const { org } = useWorkspace();
  const q = useApi<{ data: PQuote[] }>("/v2/provider/quotes?limit=50", org, 15000);
  return (
    <div className="stack">
      <PageHeader title="Quotes to sign" sub="Your signature fixes the price, deadlines and evaluation for one buyer's exact request. Most providers sign automatically from their worker; you can also sign here with the payout wallet." />
      <ApiView s={q} what="quotes" isEmpty={(d) => d.data.length === 0} empty={<StateBlock title="Nothing to sign">New quote requests for your published services appear here until they expire.</StateBlock>}>
        {(d) => <div className="stack">{d.data.map((x) => <SignRow key={x.quoteId} q={x} org={org} onDone={q.reload} />)}</div>}
      </ApiView>
    </div>
  );
}
