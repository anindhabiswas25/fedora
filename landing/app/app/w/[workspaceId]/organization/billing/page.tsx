import { Notice, PageHeader, TestnetNotice } from "@/components/ui";

/** G08: there is no billing integration. Fees are settled per job in escrow; this page says exactly that. */
export default function BillingPage() {
  return (
    <div className="stack">
      <PageHeader title="Billing" sub="There are no invoices, subscriptions or card payments." />
      <TestnetNotice />
      <Notice tone="info" title="Fees are settled per job, on chain.">
        Each signed quote states the provider, evaluator and platform fee. Funding reserves the total from your vault; settlement pays
        the fees according to the verdict. Every job's receipt is the record of what was paid. Fedora has no billing system, payment
        card handling or account balance of its own.
      </Notice>
      <p className="muted small" style={{ margin: 0 }}>Real-money use stays gated on an independent audit, legal review and chain readiness.</p>
    </div>
  );
}
