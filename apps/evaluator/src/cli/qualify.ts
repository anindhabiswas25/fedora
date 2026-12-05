import { randomUUID } from "node:crypto";
import type { Hex } from "viem";
import { type ApiClient, qualifyPending } from "../qualification/record.ts";

/**
 * pnpm --filter @fedora/evaluator qualify [--watch]
 *
 *   FEDORA_API_URL         e.g. http://127.0.0.1:3000
 *   FEDORA_PRINCIPAL_ID, FEDORA_CLIENT_SECRET
 *                          the platform qualification-runner principal (pnpm api:bootstrap); or a short-lived
 *                          PLATFORM_TOKEN for a single run
 *   ASSESSOR_PRIVATE_KEY   key that signs Agent Passports (not a worker key)
 *   CHAIN_ID               chain named in qualification agreements (third-party workers refuse others)
 *   QUALIFICATION_FIXTURE_HOST         interface the per-case fixtures bind to (default 127.0.0.1)
 *   QUALIFICATION_FIXTURE_PUBLIC_HOST  host name third-party workers use to reach them
 *   POLL_MS                with --watch, the pause between rounds (default 3000)
 *
 * Without --watch it runs every waiting qualification once and exits.
 */
const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const base = need("FEDORA_API_URL").replace(/\/$/, "");
const assessorKey = need("ASSESSOR_PRIVATE_KEY") as Hex;
const chainId = Number(need("CHAIN_ID"));
const watch = process.argv.includes("--watch");

let token: { value: string; expiresAt: number } | null = env.PLATFORM_TOKEN
  ? { value: env.PLATFORM_TOKEN, expiresAt: Number.POSITIVE_INFINITY }
  : null;
async function accessToken(): Promise<string> {
  if (token && token.expiresAt - Date.now() > 60_000) return token.value;
  const r = await fetch(`${base}/v1/auth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      principalId: need("FEDORA_PRINCIPAL_ID"),
      clientSecret: need("FEDORA_CLIENT_SECRET"),
    }),
  });
  const body = (await r.json().catch(() => null)) as { token?: string; expiresAt?: string } | null;
  if (r.status !== 201 || !body?.token) throw new Error(`sign-in failed: HTTP ${r.status}`);
  token = { value: body.token, expiresAt: Date.parse(body.expiresAt ?? "") || Date.now() + 60_000 };
  return token.value;
}

const req = async (method: "GET" | "POST", path: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${await accessToken()}`,
      ...(method === "POST"
        ? { "content-type": "application/json", "idempotency-key": randomUUID() }
        : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
const api: ApiClient = { get: (p) => req("GET", p), post: (p, b) => req("POST", p, b) };

const hosting = {
  ...(env.QUALIFICATION_FIXTURE_HOST ? { host: env.QUALIFICATION_FIXTURE_HOST } : {}),
  ...(env.QUALIFICATION_FIXTURE_PUBLIC_HOST
    ? { publicHost: env.QUALIFICATION_FIXTURE_PUBLIC_HOST }
    : {}),
};
const round = () =>
  qualifyPending(api, {
    assessorKey,
    assessorOrganization: "Fedora platform (first-party assessor)",
    chainId,
    hosting,
    log: (m) => console.log(m),
  });

if (!watch) {
  console.log(JSON.stringify(await round(), null, 2));
} else {
  let running = true;
  const stop = () => {
    running = false;
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  console.log(JSON.stringify({ msg: "qualification runner watching", api: base, chainId }));
  while (running) {
    try {
      const done = await round();
      if (done.length > 0) console.log(JSON.stringify(done));
    } catch (e) {
      console.error(JSON.stringify({ msg: "qualification round failed", error: String(e) }));
    }
    if (running) await new Promise((r) => setTimeout(r, Number(env.POLL_MS ?? 3000)));
  }
}
