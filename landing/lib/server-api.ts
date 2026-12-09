import type { NextRequest } from "next/server";

/** The Fedora API the site talks to. Server-side only: the browser never learns this address or the token. */
export const API_URL = (process.env.FEDORA_API_URL ?? "http://127.0.0.1:8090").replace(/\/$/, "");
export const SESSION_COOKIE = "fedora_session";

export function sessionToken(req: NextRequest): string | null {
  const t = req.cookies.get(SESSION_COOKIE)?.value;
  return t && /^[A-Za-z0-9._~+/=-]{16,512}$/.test(t) ? t : null;
}

/**
 * Mutations through the site must come from the site itself: same origin (when the browser sends Origin)
 * and a custom header a cross-site form cannot set. With the SameSite=Strict cookie this closes CSRF.
 */
export function sameSiteMutation(req: NextRequest): boolean {
  if (req.headers.get("x-fedora-client") !== "web") return false;
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.get("host");
  } catch {
    return false;
  }
}

export function jsonError(status: number, code: string, message: string) {
  return Response.json({ code, message, requestId: null, retryable: false }, { status, headers: { "cache-control": "no-store" } });
}

export async function callApi(path: string, init: RequestInit & { token?: string | null } = {}) {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  try {
    return await fetch(`${API_URL}${path}`, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(20_000) });
  } catch {
    return null;
  }
}
