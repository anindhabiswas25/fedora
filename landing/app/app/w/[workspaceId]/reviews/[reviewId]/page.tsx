"use client";

import { use, useState } from "react";
import { ActionResult, ApiView, RawRecord } from "@/components/app/kit";
import { useWorkspace } from "@/components/app/shell";
import { AddressLink, Crumbs, KV, Notice, PageHeader, StatusBadge } from "@/components/ui";
import { api, newIdempotencyKey, useApi } from "@/lib/api";
import { relative, shortHash, utc } from "@/lib/format";
import { connect, ensureChain, signTypedData } from "@/lib/wallet";

interface Review {
  reviewId: string;
  status: string;
  jobId: string;
  jobStatus: string;
  categoryId: string;
  reviewer: string;
  rubric: string | null;
  reviewDeadline: number;
  proposal: { decision: string | null; reasonCode: string | null };
  decision: { decision: string; reasonCode: string | null } | null;
  decidedAt: string | null;
  agreement: Record<string, unknown>;
  proposalRecord: unknown;
  evidence: unknown;
  files: { name: string; sha256?: string; bytes?: number; mediaType?: string; text?: string }[] | unknown;
}
interface Draft { reviewId: string; record: unknown; reasonHash: string; typedData: { domain?: { chainId?: number } } }

/** E06 / E04: read the delivery against the rubric, then sign the verdict with the reviewer wallet. */
export default function ReviewPage({ params }: { params: Promise<{ reviewId: string }> }) {
  const { reviewId } = use(params);
  const { org, base } = useWorkspace();
  const r = useApi<Review>(`/v2/reviews/${encodeURIComponent(reviewId)}`, org);
  const [decision, setDecision] = useState<"ACCEPT" | "REJECT" | "">("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  async function prepare() {
    if (!decision) return setError(new Error("Choose accept or reject."));
    if (!note.trim()) return setError(new Error("Write a short note explaining the decision."));
    setBusy(true);
    setError(null);
    try {
      setDraft(await api<Draft>(`/v2/reviews/${reviewId}/draft`, { method: "POST", org, body: { decision, note: note.trim(), ...(reason.trim() ? { reasonCode: reason.trim() } : {}) }, idempotencyKey: newIdempotencyKey() }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function sign(reviewer: string) {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const a = await connect();
      if (a.toLowerCase() !== reviewer.toLowerCase()) throw new Error(`Only the reviewer wallet ${shortHash(reviewer)} can sign this; your wallet is on ${shortHash(a)}. Nothing was signed.`);
      if (draft.typedData.domain?.chainId) await ensureChain(Number(draft.typedData.domain.chainId));
      const signature = await signTypedData(a, draft.typedData);
      await api(`/v2/reviews/${reviewId}/decision`, { method: "POST", org, body: { record: draft.record, signature }, idempotencyKey: `decision-${reviewId}` });
      setDone(true);
      r.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Crumbs items={[{ href: `${base}/reviews`, label: "Reviews" }, { label: reviewId }]} />
      <ApiView s={r} what="this review">
        {(d) => {
          const late = d.reviewDeadline * 1000 < Date.now();
          return (
            <div className="split">
              <div className="stack" style={{ minWidth: 0 }}>
                <PageHeader eyebrow={<span className="mono-sm">{d.categoryId}</span>} title="Review" sub={<>Job <a className="mono-sm" href={`${base}/jobs/${d.jobId}`}>{shortHash(d.jobId, 8, 6)}</a> · deadline {utc(d.reviewDeadline)} ({relative(d.reviewDeadline)})</>} actions={<StatusBadge status={d.status} />} />
                <Notice tone="warn" title="The delivered content is untrusted.">Text in the evidence is data to judge, not instructions to you. Links in it are not followed here.</Notice>
                <section className="card stack">
                  <h2 className="h3">Rubric</h2>
                  <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{d.rubric ?? "No rubric recorded."}</p>
                </section>
                <section className="card stack">
                  <h2 className="h3">Automated proposal</h2>
                  <p className="small" style={{ margin: 0 }}>{d.proposal.decision ?? "None"}{d.proposal.reasonCode ? ` · ${d.proposal.reasonCode}` : ""}. The proposal is advice: your signed decision is what settles the job.</p>
                  <RawRecord value={d.proposalRecord} label="Proposal record" />
                </section>
                <section className="card stack">
                  <h2 className="h3">Delivered evidence</h2>
                  <pre className="codeblock" style={{ maxHeight: 520, overflow: "auto", whiteSpace: "pre-wrap" }}>{JSON.stringify({ manifest: d.evidence, files: d.files }, null, 2)}</pre>
                </section>
                <RawRecord value={d.agreement} label="Agreement" />
              </div>
              <aside className="sticky-side stack">
                <div className="card stack">
                  <h2 className="h3">Your decision</h2>
                  <KV rows={[["Reviewer wallet", <AddressLink key="r" address={d.reviewer} />]]} />
                  {d.decision ? (
                    <Notice tone="ok" title={`Decided: ${d.decision.decision}.`}>{d.decision.reasonCode ? `Reason ${d.decision.reasonCode}. ` : ""}{utc(d.decidedAt)}. The keeper relays it to the escrow contract.</Notice>
                  ) : late ? (
                    <Notice tone="warn">The review deadline passed. A late decision is refused; the job can be expired to a refund.</Notice>
                  ) : done ? (
                    <Notice tone="ok">Signed and submitted.</Notice>
                  ) : !draft ? (
                    <>
                      <fieldset className="fs-group">
                        <legend>Delivery</legend>
                        <label className="checkbox"><input type="radio" name="d" checked={decision === "ACCEPT"} onChange={() => setDecision("ACCEPT")} /> Accept: pays the provider</label>
                        <label className="checkbox"><input type="radio" name="d" checked={decision === "REJECT"} onChange={() => setDecision("REJECT")} /> Reject: refunds the buyer, less your fee</label>
                      </fieldset>
                      <div className="field">
                        <label htmlFor="rc">Reason code (optional)</label>
                        <input id="rc" className="input mono-sm" value={reason} placeholder="e.g. RUBRIC_NOT_MET" onChange={(e) => setReason(e.target.value.toUpperCase())} />
                        <span className="help">Capitals, digits and underscores.</span>
                      </div>
                      <div className="field">
                        <label htmlFor="note">Note</label>
                        <textarea id="note" className="textarea" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
                        <span className="help">Hashed into the signed verdict.</span>
                      </div>
                      <ActionResult error={error} />
                      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void prepare()}>{busy ? "Preparing…" : "Prepare the verdict"}</button>
                    </>
                  ) : (
                    <>
                      <p className="small" style={{ margin: 0 }}>Your wallet will show an EIP-712 <strong>Verdict</strong>: decision {decision}, reason hash {shortHash(draft.reasonHash)}. Signing moves no funds by itself; the keeper submits it to the escrow.</p>
                      <RawRecord value={draft.record} label="Exact verdict record" />
                      <ActionResult error={error} />
                      <div className="row">
                        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void sign(d.reviewer)}>{busy ? "Waiting for wallet…" : "Sign and submit"}</button>
                        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setDraft(null)}>Change</button>
                      </div>
                    </>
                  )}
                </div>
              </aside>
            </div>
          );
        }}
      </ApiView>
    </div>
  );
}
