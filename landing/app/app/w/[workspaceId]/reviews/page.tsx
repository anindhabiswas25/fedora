"use client";

import { useState } from "react";
import { ApiView } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { PageHeader, StateBlock, StatusBadge } from "@/components/ui";
import { useApi } from "@/lib/api";
import { relative, shortHash, utc } from "@/lib/format";

interface ReviewSummary {
  reviewId: string;
  status: "OPEN" | "DECIDED" | string;
  jobId: string;
  jobStatus: string;
  categoryId: string;
  profile: { id: string; version: string } | string;
  reviewer: string;
  rubric: string | null;
  reviewDeadline: number;
  proposal: { decision: string | null; reasonCode: string | null };
  decision: { decision: string; reasonCode: string | null } | null;
  decidedAt: string | null;
  createdAt: string;
}

/** E06: reviews where one of your signed-in wallets is the evaluator of record. */
export default function ReviewsPage() {
  const { org, base } = useWorkspace();
  const [status, setStatus] = useState<"OPEN" | "DECIDED">("OPEN");
  const r = useApi<{ reviews: ReviewSummary[] }>(`/v2/reviews?status=${status}`, org, 30000);
  return (
    <div className="stack">
      <PageHeader title="Reviews assigned to me" sub="Jobs where your wallet is the human evaluator of record. Your signed verdict settles the job; nobody else can sign it for you." />
      <nav className="filter-chips" aria-label="Review state">
        {(["OPEN", "DECIDED"] as const).map((s) => <button key={s} type="button" className="filter-chip" aria-pressed={status === s} onClick={() => setStatus(s)}>{s.toLowerCase()}</button>)}
      </nav>
      <ApiView s={r} what="reviews" isEmpty={(d) => d.reviews.length === 0} empty={<StateBlock title={status === "OPEN" ? "No open reviews" : "No decided reviews"}>A review appears when a buyer names your wallet as reviewer and the provider delivers.</StateBlock>}>
        {(d) => (
          <div className="table-wrap">
            <table className="dtable">
              <thead><tr><th scope="col">Review</th><th scope="col">Category</th><th scope="col">Automated proposal</th><th scope="col">Decision</th><th scope="col">Deadline</th></tr></thead>
              <tbody>
                {d.reviews.map((x) => (
                  <tr key={x.reviewId}>
                    <td><a className="mono-sm" href={`${base}/reviews/${x.reviewId}`}>{x.reviewId}</a><br /><span className="muted small mono-sm">job {shortHash(x.jobId, 8, 4)}</span></td>
                    <td className="mono-sm">{x.categoryId}</td>
                    <td>{x.proposal.decision ?? "—"}{x.proposal.reasonCode ? <span className="muted small"> · {x.proposal.reasonCode}</span> : null}</td>
                    <td>{x.decision ? <StatusBadge status={x.decision.decision} /> : <StatusBadge status="PENDING">Not decided</StatusBadge>}</td>
                    <td className="small" title={utc(x.reviewDeadline)}>{relative(x.reviewDeadline)}</td>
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
