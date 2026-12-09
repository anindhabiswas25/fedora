import type { NextRequest } from "next/server";
import { callApi, jsonError, sameSiteMutation } from "@/lib/server-api";

/** Step 1 of wallet sign-in: the API issues an EIP-4361 message for the address to sign. */
export async function POST(req: NextRequest) {
  if (!sameSiteMutation(req)) return jsonError(403, "FORBIDDEN", "cross-site request refused");
  const body = (await req.json().catch(() => null)) as { address?: unknown } | null;
  const address = typeof body?.address === "string" ? body.address : "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return jsonError(400, "VALIDATION_FAILED", "address must be a 0x-prefixed 20-byte address");
  const res = await callApi("/v1/auth/wallet/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
  if (!res) return jsonError(503, "CHAIN_UNAVAILABLE", "The Fedora API is not reachable. Nothing was signed.");
  return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
