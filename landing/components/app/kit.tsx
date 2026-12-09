"use client";

import { type ReactNode, useState } from "react";
import { StateBlock } from "@/components/ui";
import { ApiError, type ApiState, explain } from "@/lib/api";
import { explorerTx, relative, shortHash } from "@/lib/format";
import { connect, sendTransaction, type TxRequest, waitForReceipt, WalletError } from "@/lib/wallet";

/**
 * Renders an API read in every state the UX PRD requires: loading, error (with request ID), forbidden,
 * not found, stale (last good answer kept, mutation discouraged) and finally the data.
 */
export function ApiView<T>({
  s,
  children,
  empty,
  isEmpty,
  what = "this",
}: {
  s: ApiState<T>;
  children: (data: T) => ReactNode;
  empty?: ReactNode;
  isEmpty?: (d: T) => boolean;
  what?: string;
}) {
  if (s.loading && s.data === null)
    return (
      <div className="stack" aria-busy="true" aria-label={`Loading ${what}`}>
        <div className="skeleton" style={{ height: 20, width: "40%" }} />
        <div className="skeleton" style={{ height: 80 }} />
      </div>
    );
  if (s.data === null && s.error) return <ErrorState error={s.error} retry={s.reload} what={what} />;
  if (s.data === null) return null;
  return (
    <>
      {s.stale && (
        <div className="notice warn" role="status" style={{ marginBottom: 16 }}>
          <div>
            <strong>Showing the last known state</strong> from {s.at ? relative(s.at / 1000) : "earlier"}. The latest read failed: {explain(s.error)}{" "}
            <button type="button" className="btn btn-sm" onClick={s.reload}>Retry</button>
          </div>
        </div>
      )}
      {isEmpty?.(s.data) && empty ? empty : children(s.data)}
    </>
  );
}

export function ErrorState({ error, retry, what = "this" }: { error: unknown; retry?: () => void; what?: string }) {
  const e = error instanceof ApiError ? error : null;
  if (e?.status === 401)
    return <StateBlock title="Your session ended" action={<a className="btn" href="/sign-in">Sign in again</a>}>Nothing was changed.</StateBlock>;
  if (e?.status === 403)
    return (
      <StateBlock title="You don't have permission for this" requestId={e.requestId}>
        Your role in this workspace doesn't include it. An owner or admin can change roles under Organization → Members.
      </StateBlock>
    );
  if (e?.status === 404) return <StateBlock title={`Can't find ${what}`} requestId={e.requestId}>It may not exist, or it isn't visible to this workspace.</StateBlock>;
  return (
    <StateBlock title={`Couldn't load ${what}`} requestId={e?.requestId} action={retry && <button type="button" className="btn" onClick={retry}>Retry</button>}>
      {explain(error)}
    </StateBlock>
  );
}

/** Inline result of a mutation: success only after the API acknowledged it; errors keep their request ID. */
export function ActionResult({ error, ok }: { error: unknown; ok?: ReactNode }) {
  if (error) {
    const e = error instanceof ApiError ? error : null;
    return (
      <div className="notice bad" role="alert">
        <div>
          <strong>{explain(error)}</strong>
          {e && e.reasons.length > 0 && <div className="small">Reasons: {e.reasons.join(", ")}</div>}
          {e?.requestId && <div className="small mono-sm">Request ID {e.requestId}</div>}
        </div>
      </div>
    );
  }
  if (ok) return <div className="notice ok" role="status"><div>{ok}</div></div>;
  return null;
}

export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
      aria-live="polite"
    >
      {done ? "Copied" : label}
    </button>
  );
}

/** The raw API record behind a view, for anyone who needs the exact fields (hashes, IDs, enums). */
export function RawRecord({ value, label = "Technical details" }: { value: unknown; label?: string }) {
  return (
    <details className="disclose" style={{ marginTop: 24 }}>
      <summary>{label}</summary>
      <div className="disclose-body">
        <pre className="codeblock" style={{ maxHeight: 420, overflow: "auto" }}>{JSON.stringify(value, null, 2)}</pre>
      </div>
    </details>
  );
}

type StepState = { status: "idle" | "signing" | "pending" | "confirmed" | "reverted" | "failed"; hash?: string; error?: string };

/**
 * Sends server-prepared transactions from the connected wallet, strictly in order, one confirmation at a
 * time. Each step shows its own status; a failed or reverted step stops the sequence. The hashes are given to
 * `onDone` so the caller can report them to the API (which, not this page, decides what they mean).
 */
export function TxRunner({
  txs,
  from,
  onDone,
  doneLabel = "All transactions confirmed",
}: {
  txs: TxRequest[];
  /** The wallet(s) allowed to send these transactions; any other connected wallet is stopped before sending. */
  from?: string | string[];
  onDone?: (hashes: string[]) => void | Promise<void>;
  doneLabel?: string;
}) {
  const [steps, setSteps] = useState<StepState[]>(txs.map(() => ({ status: "idle" })));
  const [running, setRunning] = useState(false);
  const [account, setAccount] = useState<string | null>(null);
  const allDone = steps.length > 0 && steps.every((s) => s.status === "confirmed");
  // A revert means the prepared transactions no longer fit the chain state: prepare fresh ones, don't resend.
  const reverted = steps.some((s) => s.status === "reverted");

  async function run() {
    setRunning(true);
    try {
      const a = await connect();
      setAccount(a);
      const allowed = (Array.isArray(from) ? from : from ? [from] : []).map((x) => x.toLowerCase());
      if (allowed.length && !allowed.includes(a)) {
        const want = allowed.map((x) => shortHash(x)).join(" or ");
        setSteps((s) => s.map((x, i) => (i === s.findIndex((y) => y.status !== "confirmed") ? { ...x, status: "failed", error: `Only ${want} can send this; the connected wallet is ${shortHash(a)}. Switch accounts in your wallet. Nothing was sent.` } : x)));
        return;
      }
      const hashes: string[] = steps.map((s) => s.hash ?? "");
      for (let i = 0; i < txs.length; i++) {
        if (steps[i]?.status === "confirmed") continue;
        const tx = txs[i];
        if (!tx) continue;
        // A step that was already submitted is only re-checked, never sent again (no duplicate payment, UX-14).
        const prior = steps[i]?.hash;
        let hash: string;
        if (prior) {
          hash = prior;
        } else {
          setSteps((s) => s.map((x, j) => (j === i ? { status: "signing" } : x)));
          hash = await sendTransaction(a, tx);
        }
        hashes[i] = hash;
        setSteps((s) => s.map((x, j) => (j === i ? { status: "pending", hash } : x)));
        const r = await waitForReceipt(hash);
        if (r !== "success") {
          setSteps((s) => s.map((x, j) => (j === i ? { status: r === "reverted" ? "reverted" : "pending", hash, error: r === "reverted" ? "The transaction reverted. Nothing after it was sent." : "Still pending. Don't send it again; check the explorer, then continue." } : x)));
          return;
        }
        setSteps((s) => s.map((x, j) => (j === i ? { status: "confirmed", hash } : x)));
      }
      await onDone?.(hashes);
    } catch (e) {
      const msg = e instanceof WalletError ? e.message : explain(e);
      setSteps((s) => {
        const i = s.findIndex((x) => x.status === "signing" || x.status === "idle");
        return s.map((x, j) => (j === i ? { ...x, status: "failed", error: msg } : x));
      });
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="stack">
      <ol className="steps">
        {txs.map((tx, i) => {
          const st = steps[i] ?? { status: "idle" };
          const state = st.status === "confirmed" ? "done" : st.status === "failed" || st.status === "reverted" ? "failed" : st.status === "idle" ? undefined : "current";
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: ordered, fixed list
            <li key={i} data-state={state}>
              <span className="dotn" aria-hidden="true">{i + 1}</span>
              <div className="st-title">{tx.description ?? `Transaction ${i + 1}`}</div>
              <div className="st-body">
                To <span className="mono-sm">{shortHash(tx.to)}</span> on chain {tx.chainId} ·{" "}
                {st.status === "idle" && "Not sent"}
                {st.status === "signing" && "Confirm it in your wallet…"}
                {st.status === "pending" && "Submitted, waiting for confirmation"}
                {st.status === "confirmed" && "Confirmed"}
                {st.status === "reverted" && "Reverted"}
                {st.status === "failed" && "Not sent"}
                {st.hash && (
                  <> · <a href={explorerTx(st.hash)} target="_blank" rel="noopener noreferrer" className="mono-sm">{shortHash(st.hash)}</a></>
                )}
                {st.error && <div style={{ color: "var(--rose-fg)" }}>{st.error}</div>}
              </div>
            </li>
          );
        })}
      </ol>
      {allDone ? (
        <div className="notice ok" role="status"><div>{doneLabel}</div></div>
      ) : (
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void run()} disabled={running || reverted}>
            {running ? "Waiting for your wallet…" : steps.some((s) => s.status !== "idle") ? "Continue" : `Sign and send ${txs.length > 1 ? `${txs.length} transactions` : "the transaction"}`}
          </button>
          {account && <span className="muted small">Wallet {shortHash(account)}</span>}
        </div>
      )}
    </div>
  );
}
