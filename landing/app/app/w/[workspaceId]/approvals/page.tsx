"use client";

import { ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { Amount, PageHeader, StateBlock } from "@/components/ui";
import { useApi } from "@/lib/api";
import { shortHash } from "@/lib/format";

interface FundingRequest { source: "schedule" | "workflow"; sourceId: string; quoteId: string; jobId: string; mandateId: string; totalBaseUnits: string }

/** B09: signed quotes from schedules and workflow runs that still need the buyer's funding transaction. */
export default function ApprovalsPage() {
  const { org, base } = useWorkspace();
  const r = useApi<{ data: FundingRequest[] }>("/v2/funding-requests", org, 20000);
  return (
    <div className="stack">
      <PageHeader title="Funding requests" sub="Quotes that schedules and workflow runs obtained under your mandate. Each still needs a funding transaction from the mandate's agent wallet; nothing is funded automatically from this page." />
      <ApiView s={r} what="funding requests" isEmpty={(d) => d.data.length === 0} empty={<StateBlock title="Nothing waiting">Active schedules and running workflows put their signed quotes here.</StateBlock>}>
        {(d) => (
          <div className="table-wrap">
            <table className="dtable">
              <thead><tr><th scope="col">From</th><th scope="col">Quote</th><th scope="col">Job</th><th scope="col" className="num">Total</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
              <tbody>
                {d.data.map((f) => (
                  <tr key={f.quoteId}>
                    <td>{f.source} <span className="mono-sm muted">{shortHash(f.sourceId, 10, 4)}</span></td>
                    <td className="mono-sm">{f.quoteId}</td>
                    <td className="mono-sm">{shortHash(f.jobId, 8, 6)}</td>
                    <td className="num"><Amount baseUnits={f.totalBaseUnits} /></td>
                    <td><a className="btn btn-sm btn-primary" href={`${base}/requests/${f.quoteId}`}>Review and fund</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ApiView>
    </div>
  );
}
