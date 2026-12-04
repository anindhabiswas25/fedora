import { randomUUID } from "node:crypto";
import type { Hex } from "viem";
import { type ApiClient, qualifyPending } from "../qualification/record.ts";

/**
 * pnpm --filter @fedora/evaluator qualify
 *
 *   FEDORA_API_URL         e.g. http://127.0.0.1:3000
 *   PLATFORM_TOKEN         access token of the platform qualification-runner principal (api:bootstrap)
 *   ASSESSOR_PRIVATE_KEY   key that signs Agent Passports (not a worker key)
 */
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const base = need("FEDORA_API_URL").replace(/\/$/, "");
const token = need("PLATFORM_TOKEN");
const assessorKey = need("ASSESSOR_PRIVATE_KEY") as Hex;

const req = async (method: "GET" | "POST", path: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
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

const results = await qualifyPending(api, {
  assessorKey,
  assessorOrganization: "Fedora platform (first-party assessor)",
  log: (m) => console.log(m),
});
console.log(JSON.stringify(results, null, 2));
