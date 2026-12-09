import type { NextRequest } from "next/server";
import { callApi, jsonError, sameSiteMutation, sessionToken } from "@/lib/server-api";

/**
 * The workspace's only way to reach the Fedora API. It adds the session token from the httpOnly cookie,
 * forwards only /v1 and /v2 paths, and passes Fedora-Org and Idempotency-Key through. It never decides
 * anything itself: authorization, tenancy, policy and state are the API's.
 */
type Ctx = { params: Promise<{ path: string[] }> };

const SEGMENT = /^[A-Za-z0-9_.:~@-]{1,200}$/;

async function forward(req: NextRequest, ctx: Ctx, method: string) {
  const { path } = await ctx.params;
  if (!path.length || (path[0] !== "v1" && path[0] !== "v2") || path.some((s) => !SEGMENT.test(s) || s === "." || s === ".."))
    return jsonError(404, "NOT_FOUND", "no such route");
  if (method !== "GET" && !sameSiteMutation(req)) return jsonError(403, "FORBIDDEN", "cross-site request refused");
  const token = sessionToken(req);
  const isArtifactDownload = path[1] === "artifacts" && path.length === 3;
  if (!token && !isArtifactDownload) return jsonError(401, "AUTH_REQUIRED", "Sign in to continue.");

  const headers = new Headers();
  const org = req.headers.get("x-fedora-org");
  if (org && /^org_[A-Za-z0-9]{1,64}$/.test(org)) headers.set("fedora-org", org);
  const idem = req.headers.get("idempotency-key");
  if (idem && idem.length <= 255) headers.set("idempotency-key", idem);
  let body: string | undefined;
  if (method !== "GET" && method !== "DELETE") {
    body = await req.text();
    if (body.length > 256 * 1024) return jsonError(413, "VALIDATION_FAILED", "request too large");
    headers.set("content-type", "application/json");
  }

  const res = await callApi(`/${path.join("/")}${req.nextUrl.search}`, { method, headers, body, token });
  if (!res) return jsonError(503, "CHAIN_UNAVAILABLE", "The Fedora API is not reachable right now. Check the status page before retrying.");

  const out = new Headers({ "cache-control": "no-store", "x-content-type-options": "nosniff" });
  const rid = res.headers.get("x-request-id");
  if (rid) out.set("x-request-id", rid);
  if (isArtifactDownload) {
    // Evidence is untrusted provider output: never rendered by the browser, only downloaded or shown as text.
    out.set("content-type", "application/octet-stream");
    out.set("content-disposition", `attachment; filename="evidence-${path[2]?.slice(0, 12) ?? "file"}"`);
    out.set("content-security-policy", "sandbox; default-src 'none'");
    return new Response(res.body, { status: res.status, headers: out });
  }
  out.set("content-type", res.headers.get("content-type") ?? "application/json");
  return new Response(await res.arrayBuffer(), { status: res.status, headers: out });
}

export const GET = (req: NextRequest, ctx: Ctx) => forward(req, ctx, "GET");
export const POST = (req: NextRequest, ctx: Ctx) => forward(req, ctx, "POST");
export const PUT = (req: NextRequest, ctx: Ctx) => forward(req, ctx, "PUT");
export const DELETE = (req: NextRequest, ctx: Ctx) => forward(req, ctx, "DELETE");
