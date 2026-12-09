"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { StateBlock } from "@/components/ui";
import { CHAIN_ID, CHAIN_NAME } from "@/lib/format";
import { type Me, type Membership, useSession } from "./session";

type Mode = "buy" | "build" | "evaluate" | "org";

interface Item {
  href: string;
  label: string;
}

/** What each organization kind can do, from the API's scopes (apps/api/src/auth.ts SCOPES). */
const MODES: { id: Mode; label: string; kinds: string[]; primary: Item[]; secondary: Item[] }[] = [
  {
    id: "buy",
    label: "Buy",
    kinds: ["customer"],
    primary: [
      { href: "overview", label: "Overview" },
      { href: "explore", label: "Explore" },
      { href: "request/new", label: "New request" },
      { href: "jobs", label: "Jobs" },
      { href: "approvals", label: "Funding requests" },
    ],
    secondary: [
      { href: "requests", label: "Quotes" },
      { href: "wallet", label: "Wallet and mandates" },
      { href: "workflows", label: "Workflows and schedules" },
      { href: "entitlements", label: "Leases" },
      { href: "connections", label: "Agent connections" },
    ],
  },
  {
    id: "build",
    label: "Studio",
    kinds: ["provider"],
    primary: [
      { href: "studio", label: "Studio overview" },
      { href: "studio/services", label: "Services" },
      { href: "studio/quotes", label: "Quotes to sign" },
      { href: "studio/jobs", label: "Provider jobs" },
      { href: "studio/earnings", label: "Earnings" },
    ],
    secondary: [
      { href: "studio/profile", label: "Provider profile" },
      { href: "connections", label: "Credentials" },
      { href: "entitlements", label: "Leases" },
    ],
  },
  {
    id: "evaluate",
    label: "Evaluate",
    kinds: ["evaluator"],
    primary: [{ href: "evaluate", label: "Evaluator overview" }],
    secondary: [],
  },
  {
    id: "org",
    label: "Organization",
    kinds: ["customer", "provider", "evaluator"],
    primary: [
      { href: "organization", label: "Overview" },
      { href: "organization/members", label: "Members and roles" },
      { href: "organization/policy", label: "Policy" },
      { href: "organization/audit", label: "Audit" },
      { href: "organization/billing", label: "Billing" },
    ],
    secondary: [],
  },
];

const ALWAYS: Item[] = [
  { href: "reviews", label: "Reviews assigned to me" },
  { href: "notifications", label: "Notifications" },
  { href: "settings", label: "Settings" },
  { href: "support", label: "Support" },
];

interface Workspace {
  me: Me;
  ws: Membership;
  base: string;
  /** Sends Fedora-Org on every call, so a person in several organizations acts in the one on screen. */
  org: string;
}
const WsCtx = createContext<Workspace | null>(null);
export function useWorkspace(): Workspace {
  const c = useContext(WsCtx);
  if (!c) throw new Error("useWorkspace outside the workspace shell");
  return c;
}

function modeFor(path: string, kind: string): Mode {
  const rest = path.split("/").slice(4).join("/");
  if (rest.startsWith("studio")) return "build";
  if (rest.startsWith("evaluate")) return "evaluate";
  if (rest.startsWith("organization")) return "org";
  if (kind === "provider") return "build";
  if (kind === "evaluator") return "evaluate";
  return "buy";
}

export function WorkspaceShell({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const { state, signOut } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [pathname]);
  const signedOut = state.status === "signed-out";
  useEffect(() => {
    if (!signedOut) return;
    // Resume the same workspace page after sign-in; safeNext() on the sign-in page refuses anything off-site.
    const next = pathname.split("/").slice(4).join("/");
    router.replace(`/sign-in?next=${encodeURIComponent(next)}`);
  }, [signedOut, pathname, router]);

  if (state.status === "loading") {
    return <div className="app-main"><div className="skeleton" style={{ height: 32, width: 240 }} aria-label="Loading workspace" /></div>;
  }
  if (state.status === "unavailable") {
    return (
      <div className="page-narrow">
        <StateBlock title="The workspace can't load right now" action={<a className="btn" href="/status">Check platform status</a>}>
          {state.message} Nothing was changed. Pending transactions are safe on chain and will show here once the API is back.
        </StateBlock>
      </div>
    );
  }
  if (state.status === "signed-out") {
    return <div className="app-main"><p className="muted">Sign-in needed. Redirecting…</p></div>;
  }
  const me = state.me;
  const ws = me.memberships.find((m) => m.orgId === workspaceId);
  if (!ws) {
    // Same answer whether the workspace exists or not: no existence oracle (UX-27).
    return (
      <div className="page-narrow">
        <StateBlock title="You don't have access to this workspace" action={<a className="btn" href="/app">Choose a workspace</a>}>
          It may not exist, or you are not a member of it.
        </StateBlock>
      </div>
    );
  }
  const base = `/app/w/${ws.orgId}`;
  const mode = modeFor(pathname, ws.kind);
  const current = (href: string) => {
    const full = `${base}/${href}`;
    return pathname === full || (pathname.startsWith(`${full}/`) && href !== "studio" && href !== "organization") ? "page" : undefined;
  };
  const modeDef = MODES.find((m) => m.id === mode) ?? MODES[0];

  return (
    <WsCtx.Provider value={{ me, ws, base, org: ws.orgId }}>
      <div className="app-root">
        <div className="testnet-strip" role="note">
          {CHAIN_NAME} (chain {CHAIN_ID}). tUSD8 has no real-world value. The contracts are unaudited.
        </div>
        <header className="app-top">
          <button type="button" className="btn btn-sm app-menu-btn" aria-expanded={menu} aria-controls="app-side" onClick={() => setMenu((m) => !m)}>
            Menu
          </button>
          <a className="logo" href="/" aria-label="fedora_ home">fedora<span className="logo-accent">_</span></a>
          <label className="sr-only" htmlFor="ws-select">Workspace</label>
          <select
            id="ws-select"
            className="select ws-select"
            value={ws.orgId}
            onChange={(e) => {
              // A workspace switch drops this tenant's in-memory state by navigating to the other tenant's root.
              window.location.assign(`/app/w/${e.target.value}/overview`);
            }}
          >
            {me.memberships.map((m) => (
              <option key={m.orgId} value={m.orgId}>
                {m.name} · {m.kind}
              </option>
            ))}
          </select>
          <span className="spacer" />
          <a className="btn btn-ghost btn-sm hide-sm" href="/docs">Help</a>
          <span className="muted small hide-sm mono-sm" title={me.wallets[0]}>{me.wallets[0] ? `${me.wallets[0].slice(0, 6)}…${me.wallets[0].slice(-4)}` : "no wallet"}</span>
          <button type="button" className="btn btn-sm" onClick={() => void signOut()}>Sign out</button>
        </header>
        <div className="app-body">
          <nav className="app-side" id="app-side" data-open={menu ? "true" : "false"} aria-label="Workspace">
            <div className="mode-switch" role="list" aria-label="Mode">
              {MODES.map((m) => {
                const enabled = m.kinds.includes(ws.kind);
                const target = enabled ? `${base}/${m.primary[0]?.href ?? "overview"}` : `${base}/settings/modes#${m.id}`;
                return (
                  <a key={m.id} role="listitem" href={target} aria-current={m.id === mode ? "true" : undefined} title={enabled ? undefined : `Needs a ${m.kinds.join(" or ")} organization`} style={enabled ? undefined : { opacity: 0.5 }}>
                    {m.label}
                  </a>
                );
              })}
            </div>
            {modeDef.kinds.includes(ws.kind) ? (
              <>
                {modeDef.primary.map((i) => (
                  <a key={i.href} className="side-link" href={`${base}/${i.href}`} aria-current={current(i.href)}>{i.label}</a>
                ))}
                {modeDef.secondary.length > 0 && <div className="side-grp">More</div>}
                {modeDef.secondary.map((i) => (
                  <a key={i.href} className="side-link" href={`${base}/${i.href}`} aria-current={current(i.href)}>{i.label}</a>
                ))}
              </>
            ) : (
              <p className="muted small" style={{ padding: "0 10px" }}>
                This workspace is a {ws.kind} organization. {modeDef.label} needs a {modeDef.kinds.join(" or ")} organization.{" "}
                <a href="/onboarding" style={{ color: "var(--emerald-300)" }}>Create one</a>
              </p>
            )}
            <div className="side-grp">You</div>
            {ALWAYS.map((i) => (
              <a key={i.href} className="side-link" href={`${base}/${i.href}`} aria-current={current(i.href)}>{i.label}</a>
            ))}
            <div className="side-grp">Role</div>
            <p className="muted small" style={{ padding: "0 10px", margin: 0 }}>{ws.role.replace(/_/g, " ")} in {ws.name}</p>
          </nav>
          <main className="app-main" id="main">{children}</main>
        </div>
      </div>
    </WsCtx.Provider>
  );
}
