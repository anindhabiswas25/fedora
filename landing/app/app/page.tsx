"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ActionResult, ApiView } from "@/components/app/kit";
import { safeNext, useSession } from "@/components/app/session";
import { ArrowIcon, PageHeader, StateBlock } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { utc } from "@/lib/format";

interface Invitation {
  invitationId?: string;
  id?: string;
  orgId: string;
  organization?: string;
  role: string;
  expiresAt?: string;
}

const KINDS: Record<string, string> = {
  customer: "Buy services, fund jobs, govern spending",
  provider: "Publish services, deliver jobs, earn",
  evaluator: "Register evaluator keys, verify deliveries",
};

function Entry() {
  const { state, refresh, signOut } = useSession();
  const router = useRouter();
  const sp = useSearchParams();
  const next = safeNext(sp.get("next"));
  const signedIn = state.status === "signed-in";
  const invites = useApi<{ data: Invitation[] }>(signedIn ? "/v2/invitations" : null, null);
  const [actError, setActError] = useState<unknown>(null);

  useEffect(() => {
    if (state.status === "signed-out") router.replace(`/sign-in${next ? `?next=${encodeURIComponent(next)}` : ""}`);
    // With exactly one workspace and a resume target, go straight back to where the person was.
    if (state.status === "signed-in" && next && state.me.memberships.length === 1) {
      router.replace(`/app/w/${state.me.memberships[0]?.orgId}/${next}`);
    }
  }, [state, next, router]);

  if (state.status === "loading" || state.status === "signed-out")
    return <div className="page-narrow"><div className="skeleton" style={{ height: 40 }} aria-label="Loading" /></div>;
  if (state.status === "unavailable")
    return (
      <div className="page-narrow">
        <StateBlock title="The workspace can't load right now" action={<a className="btn" href="/status">Check status</a>}>{state.message}</StateBlock>
      </div>
    );

  const me = state.me;
  async function respond(id: string, accept: boolean) {
    setActError(null);
    try {
      await api(`/v2/invitations/${encodeURIComponent(id)}/${accept ? "accept" : "decline"}`, { method: "POST", body: {} });
      invites.reload();
      refresh();
    } catch (e) {
      setActError(e);
    }
  }

  return (
    <div className="page-narrow">
      <div className="row-between" style={{ marginBottom: 32 }}>
        <a className="logo" href="/" aria-label="fedora_ home" style={{ display: "inline-flex", flex: "none" }}>fedora<span className="logo-accent">_</span></a>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void signOut()}>Sign out</button>
      </div>
      <PageHeader
        eyebrow="Workspaces"
        title="Choose a workspace"
        sub={next ? "Pick the workspace to continue in. You'll return to the page you were on." : "Each workspace is an organization with its own members, policy, wallet and jobs. Your identity is the same in all of them."}
        actions={me.memberships.length > 0 ? <a className="btn" href="/onboarding">Create a workspace</a> : undefined}
      />
      {me.memberships.length === 0 ? (
        <StateBlock title="You're not in any workspace yet" action={<a className="btn btn-primary" href="/onboarding">Set up your first workspace <ArrowIcon /></a>}>
          Create one to buy, sell or evaluate, or ask an owner to invite your wallet {me.wallets[0] ? <span className="mono-sm">{me.wallets[0]}</span> : null}.
        </StateBlock>
      ) : (
        <div className="stack">
          {me.memberships.map((m) => (
            <a key={m.orgId} className="card card-link" href={`/app/w/${m.orgId}/${next ?? (m.kind === "provider" ? "studio" : m.kind === "evaluator" ? "evaluate" : "overview")}`}>
              <div className="row-between">
                <span className="card-title">{m.name}</span>
                <span className="chip">{m.kind}</span>
              </div>
              <span className="card-text">{KINDS[m.kind] ?? ""} · your role: {m.role.replace(/_/g, " ")}</span>
              <span className="mono-sm muted">{m.orgId}</span>
            </a>
          ))}
        </div>
      )}

      <section className="section" aria-labelledby="inv">
        <h2 className="section-title" id="inv">Invitations</h2>
        <ActionResult error={actError} />
        <ApiView s={invites} what="invitations" isEmpty={(d) => d.data.length === 0} empty={<p className="muted">No pending invitations.</p>}>
          {(d) => (
            <div className="stack">
              {d.data.map((i) => {
                const id = i.invitationId ?? i.id ?? "";
                return (
                  <div key={id} className="card row-between">
                    <div>
                      <div className="card-title">{i.organization ?? i.orgId}</div>
                      <div className="muted small">Role {i.role}{i.expiresAt ? ` · expires ${utc(i.expiresAt)}` : ""}</div>
                    </div>
                    <div className="row">
                      <button type="button" className="btn btn-sm" onClick={() => void respond(id, false)}>Decline</button>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => void respond(id, true)}>Accept</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </ApiView>
      </section>
    </div>
  );
}

/** A03: resume a workspace or choose another; pending invitations are answered here. */
export default function AppEntry() {
  return (
    <Suspense fallback={<div className="page-narrow"><div className="skeleton" style={{ height: 40 }} /></div>}>
      <Entry />
    </Suspense>
  );
}
