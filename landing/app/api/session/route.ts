import type { NextRequest } from "next/server";
import { callApi, jsonError, SESSION_COOKIE, sameSiteMutation, sessionToken } from "@/lib/server-api";

const cookieBase = () => ({
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
});

/** Who is signed in: the API's /v1/me for the session cookie, or 401. */
export async function GET(req: NextRequest) {
  const token = sessionToken(req);
  if (!token) return jsonError(401, "AUTH_REQUIRED", "not signed in");
  const res = await callApi("/v1/me", { token });
  if (!res) return jsonError(503, "CHAIN_UNAVAILABLE", "The Fedora API is not reachable.");
  return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

/**
 * Step 2 of wallet sign-in: the signed challenge is verified by the API, and the session token it returns is
 * kept in an httpOnly, SameSite=Strict cookie. Page JavaScript never sees the token.
 */
export async function POST(req: NextRequest) {
  if (!sameSiteMutation(req)) return jsonError(403, "FORBIDDEN", "cross-site request refused");
  const body = (await req.json().catch(() => null)) as { challengeId?: unknown; signature?: unknown } | null;
  if (typeof body?.challengeId !== "string" || typeof body?.signature !== "string")
    return jsonError(400, "VALIDATION_FAILED", "challengeId and signature are required");
  const res = await callApi("/v1/auth/wallet/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ challengeId: body.challengeId, signature: body.signature }),
  });
  if (!res) return jsonError(503, "CHAIN_UNAVAILABLE", "The Fedora API is not reachable.");
  const data = (await res.json().catch(() => null)) as
    | { token?: string; expiresAt?: string; principalId?: string; address?: string }
    | null;
  if (!res.ok || !data?.token) return Response.json(data ?? { code: "AUTH_REQUIRED", message: "sign-in failed" }, { status: res.status || 401 });
  const expires = data.expiresAt ? new Date(data.expiresAt) : undefined;
  const out = Response.json(
    { principalId: data.principalId, address: data.address, expiresAt: data.expiresAt },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
  const parts = [`${SESSION_COOKIE}=${data.token}`, "Path=/", "HttpOnly", "SameSite=Strict"];
  if (cookieBase().secure) parts.push("Secure");
  if (expires && !Number.isNaN(expires.getTime())) parts.push(`Expires=${expires.toUTCString()}`);
  out.headers.append("set-cookie", parts.join("; "));
  return out;
}

/** Sign out: the cookie is cleared. (The API session itself expires on its own TTL.) */
export async function DELETE(req: NextRequest) {
  if (!sameSiteMutation(req)) return jsonError(403, "FORBIDDEN", "cross-site request refused");
  // Revoke the token on the server first, so a copied cookie stops working too. The cookie is cleared
  // either way; if the API can't be reached, say so instead of claiming the session ended.
  const token = sessionToken(req);
  let revoked = true;
  if (token) {
    const r = await callApi("/v1/auth/logout", {
      method: "POST",
      token,
      headers: { "idempotency-key": crypto.randomUUID() },
    });
    // 401: the token was already expired or revoked, which is the outcome we want.
    revoked = !!r && (r.ok || r.status === 401);
  }
  const out = revoked
    ? new Response(null, { status: 204 })
    : Response.json(
        { code: "UPSTREAM_UNAVAILABLE", message: "Signed out of this browser, but the API couldn't be reached to end the session. It expires on its own.", requestId: null, retryable: true },
        { status: 502 },
      );
  out.headers.append("set-cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
  return out;
}
