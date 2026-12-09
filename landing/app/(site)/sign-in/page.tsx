"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { safeNext } from "@/components/app/session";
import { Notice, PageHeader } from "@/components/ui";
import { CHAIN_ID } from "@/lib/format";
import { connect, ensureChain, hasWallet, signMessage, WalletError } from "@/lib/wallet";

type Step = "idle" | "connecting" | "challenge" | "signing" | "verifying" | "done";

function SignIn() {
  const sp = useSearchParams();
  const next = safeNext(sp.get("next"));
  const [step, setStep] = useState<Step>("idle");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Detected after mount: the server can't know whether the visitor has a wallet extension.
  const [wallet, setWallet] = useState<boolean | null>(null);
  useEffect(() => setWallet(hasWallet()), []);

  async function run() {
    setError(null);
    try {
      setStep("connecting");
      const address = await connect();
      setStep("challenge");
      const c = await fetch("/api/session/challenge", {
        method: "POST",
        headers: { "content-type": "application/json", "x-fedora-client": "web" },
        body: JSON.stringify({ address }),
      });
      const ch = (await c.json().catch(() => null)) as { challengeId?: string; message?: string } | null;
      if (!c.ok || !ch?.challengeId || !ch.message) throw new Error((ch as { message?: string } | null)?.message ?? "Could not start sign-in.");
      setMessage(ch.message);
      // Wallets refuse a SIWE message whose "Chain ID" differs from their active network, so switch first.
      const chainLine = /^Chain ID: (\d+)$/m.exec(ch.message);
      await ensureChain(chainLine ? Number(chainLine[1]) : CHAIN_ID);
      setStep("signing");
      const signature = await signMessage(address, ch.message);
      setStep("verifying");
      const v = await fetch("/api/session", {
        method: "POST",
        headers: { "content-type": "application/json", "x-fedora-client": "web" },
        body: JSON.stringify({ challengeId: ch.challengeId, signature }),
      });
      if (!v.ok) throw new Error("The signature was not accepted. Request a new sign-in message and try again.");
      setStep("done");
      window.location.assign(next ? `/app?next=${encodeURIComponent(next)}` : "/app");
    } catch (e) {
      setStep("idle");
      setError(e instanceof WalletError || e instanceof Error ? e.message : "Sign-in failed.");
    }
  }

  const busy = step !== "idle" && step !== "done";
  return (
    <div className="page-narrow">
      <PageHeader
        eyebrow="Sign in"
        title="Sign in to Fedora"
        sub="Use your email or any wallet you already have. Fedora identifies you by a signed sign-in message: it proves you control the address, and it never moves funds or approves spending."
      />
      <div className="card stack">
        {wallet === false && step === "idle" && (
          <Notice tone="warn" title="Sign-in is not configured on this site.">
            The site has no wallet sign-in configured (NEXT_PUBLIC_PRIVY_APP_ID). You can still browse services and docs.
          </Notice>
        )}
        <ol className="steps" aria-live="polite">
          <li data-state={["challenge", "signing", "verifying", "done"].includes(step) ? "done" : step === "connecting" ? "current" : undefined}>
            <span className="dotn" aria-hidden="true">1</span>
            <div className="st-title">Connect a wallet or use your email</div>
            <div className="st-body">Email sign-in creates a wallet for you. Only your address is shared with Fedora.</div>
          </li>
          <li data-state={["verifying", "done"].includes(step) ? "done" : step === "signing" || step === "challenge" ? "current" : undefined}>
            <span className="dotn" aria-hidden="true">2</span>
            <div className="st-title">Sign the sign-in message</div>
            <div className="st-body">Single use, valid for five minutes. It names this site and says it does not move funds.</div>
          </li>
          <li data-state={step === "done" ? "done" : step === "verifying" ? "current" : undefined}>
            <span className="dotn" aria-hidden="true">3</span>
            <div className="st-title">Open your workspace</div>
            <div className="st-body">Your session is kept in a secure cookie that page scripts cannot read.</div>
          </li>
        </ol>
        {message && (
          <details className="disclose">
            <summary>The exact message you are signing</summary>
            <div className="disclose-body"><pre className="codeblock" style={{ whiteSpace: "pre-wrap" }}>{message}</pre></div>
          </details>
        )}
        {error && <div className="notice bad" role="alert"><div>{error}</div></div>}
        <div className="row">
          <button type="button" className="btn btn-primary" onClick={() => void run()} disabled={busy || wallet !== true}>
            {busy ? "Check your wallet…" : "Sign in with email or wallet"}
          </button>
          <a className="btn btn-ghost" href="/marketplace">Keep browsing</a>
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Fedora never asks for a seed phrase or private key. New here? Signing in creates your identity; you then create
          or join a workspace. By continuing you accept the <a href="/legal/terms" style={{ color: "var(--emerald-300)" }}>testnet terms</a>.
        </p>
      </div>
    </div>
  );
}

/** A01: authenticate only when a protected action needs it, then resume the intended page. */
export default function SignInPage() {
  return (
    <Suspense fallback={<div className="page-narrow"><div className="skeleton" style={{ height: 40 }} /></div>}>
      <SignIn />
    </Suspense>
  );
}
