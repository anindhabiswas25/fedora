"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { disconnectWallet } from "@/lib/wallet";

export interface Membership {
  orgId: string;
  role: string;
  kind: "customer" | "provider" | "evaluator" | string;
  name: string;
}
export interface Me {
  principalId: string;
  kind: string;
  orgId: string | null;
  scopes: string[];
  wallets: string[];
  memberships: Membership[];
}

type SessionState =
  | { status: "loading" }
  | { status: "signed-out" }
  | { status: "unavailable"; message: string }
  | { status: "signed-in"; me: Me };

const Ctx = createContext<{ state: SessionState; refresh: () => void; signOut: () => Promise<void> } | null>(null);

/** Reads who is signed in from /api/session (the API's /v1/me). The token itself stays in an httpOnly cookie. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const refresh = useCallback(() => {
    fetch("/api/session", { cache: "no-store", credentials: "same-origin" })
      .then(async (r) => {
        if (r.status === 401) return setState({ status: "signed-out" });
        if (!r.ok) return setState({ status: "unavailable", message: "The Fedora API is not reachable right now." });
        setState({ status: "signed-in", me: (await r.json()) as Me });
      })
      .catch(() => setState({ status: "unavailable", message: "The network request failed." }));
  }, []);
  useEffect(refresh, [refresh]);
  const signOut = useCallback(async () => {
    const r = await fetch("/api/session", { method: "DELETE", headers: { "x-fedora-client": "web" }, credentials: "same-origin" }).catch(() => null);
    if (!r || (!r.ok && r.status !== 401)) {
      const body = (await r?.json().catch(() => null)) as { message?: string } | null;
      window.alert(body?.message ?? "Signed out of this browser, but the session couldn't be ended on the server. It expires on its own.");
    }
    // Tenant-scoped browser data goes with the session (UX PRD §2), including keys older builds stored.
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith("fedora:")) localStorage.removeItem(k);
      sessionStorage.clear();
    } catch {}
    await disconnectWallet();
    setState({ status: "signed-out" });
    window.location.assign("/");
  }, []);
  return <Ctx.Provider value={{ state, refresh, signOut }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useSession outside SessionProvider");
  return c;
}

/** Only a path inside the workspace is accepted as a resume target, so a link can never redirect off-site. */
export function safeNext(next: string | null | undefined): string | null {
  if (!next) return null;
  if (!/^[a-z0-9][a-z0-9/_.?=&%-]{0,300}$/i.test(next) || next.includes("..") || next.includes("//")) return null;
  return next;
}
