"use client";

import { useSession } from "@/components/app/session";
import { useWorkspace } from "@/components/app/shell";
import { KV, PageHeader } from "@/components/ui";
import { CHAIN_ID, CHAIN_NAME, EXPLORER } from "@/lib/format";

/** A06: account and session. */
export default function SettingsPage() {
  const { me, base } = useWorkspace();
  const { signOut } = useSession();
  return (
    <div className="stack">
      <PageHeader title="Settings" sub="Your account is your wallet: there's no password to change and no email on file." />
      <section className="card stack">
        <h2 className="h3">Account</h2>
        <KV rows={[
          ["Principal", <span key="p" className="mono-sm">{me.principalId}</span>],
          ["Wallets", <span key="w" className="mono-sm">{me.wallets.join(", ")}</span>],
          ["Workspaces", String(me.memberships.length)],
        ]} />
      </section>
      <section className="card stack">
        <h2 className="h3">Network</h2>
        <KV rows={[["Chain", `${CHAIN_NAME} (${CHAIN_ID})`], ["Explorer", <a key="e" href={EXPLORER} target="_blank" rel="noreferrer">{EXPLORER}</a>]]} />
      </section>
      <section className="card stack">
        <h2 className="h3">Session</h2>
        <p className="muted small" style={{ margin: 0 }}>Your session is an http-only cookie this site can't read from page scripts. Signing out ends it on the server too, so a copied cookie stops working.</p>
        <div className="row">
          <a className="btn" href={`${base}/settings/modes`}>Workspace modes</a>
          <button type="button" className="btn btn-danger" onClick={() => void signOut()}>Sign out</button>
        </div>
      </section>
      <section className="card stack">
        <h2 className="h3">Appearance</h2>
        <p className="muted small" style={{ margin: 0 }}>Only the dark theme exists today. Motion follows your system's reduced-motion setting.</p>
      </section>
    </div>
  );
}
