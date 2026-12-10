"use client";

import { useWorkspace } from "@/components/app/shell";
import { Notice, PageHeader } from "@/components/ui";

/** A08: how to get help, honestly: no ticket desk exists yet. */
export default function SupportPage() {
  const { ws } = useWorkspace();
  return (
    <div className="stack">
      <PageHeader title="Support" sub="Self-serve help for the testnet." />
      <Notice tone="info" title="There's no support desk yet.">
        When something fails, the error message carries a request ID. Keep it with the job ID or quote ID; the audit log under Organization shows the same correlation ID.
      </Notice>
      <div className="grid-2">
        <a className="card card-link stack-sm" href="/docs/troubleshooting"><span className="card-title">Troubleshooting</span><span className="muted small">Stuck funding, expired quotes, refunds, claims.</span></a>
        <a className="card card-link stack-sm" href="/docs/trust-assumptions"><span className="card-title">Trust assumptions</span><span className="muted small">What Fedora, providers and evaluators can and can't do.</span></a>
        <a className="card card-link stack-sm" href="/status"><span className="card-title">Platform status</span><span className="muted small">Is the API answering right now.</span></a>
        <a className="card card-link stack-sm" href="/help"><span className="card-title">Help center</span><span className="muted small">Common questions.</span></a>
      </div>
      <p className="muted small" style={{ margin: 0 }}>Workspace <span className="mono-sm">{ws.orgId}</span>.</p>
    </div>
  );
}
