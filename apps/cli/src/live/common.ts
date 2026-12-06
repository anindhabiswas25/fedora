/**
 * Shared plumbing for live runs on QDay Aevum: chain settings and keys from .secrets/aevum (keys are never
 * printed), API calls, wallet sign-in, the CLI in-process, resumable state and quick-tunnel discovery.
 */

import { Resolver } from "node:dns/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createPublicClient, defineChain, type Hex, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { runCli } from "../main.ts";

export const ROOT = path.resolve(import.meta.dirname, "../../../..");
export const SECRETS = path.join(ROOT, ".secrets/aevum");
export const API = process.env.FEDORA_API_URL ?? "http://127.0.0.1:8090";

const envFile = (f: string) =>
  Object.fromEntries(
    readFileSync(path.join(SECRETS, f), "utf8")
      .split("\n")
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  ) as Record<string, string>;

export const chainEnv = envFile("chain.env");
export const runnerEnv = envFile("runner.env");
export const key = (role: string) =>
  readFileSync(path.join(SECRETS, "keys", role), "utf8").trim() as Hex;
export const account = (role: string) => privateKeyToAccount(key(role));

export const chain = defineChain({
  id: Number(chainEnv.CHAIN_ID),
  name: "aevum",
  nativeCurrency: { name: "QDAY", symbol: "QDAY", decimals: 18 },
  rpcUrls: { default: { http: [chainEnv.QDAY_RPC_URL as string] } },
});
export const publicClient = createPublicClient({ chain, transport: http(chainEnv.QDAY_RPC_URL) });

export const log = (msg: string, data?: unknown) =>
  console.log(
    `[${new Date().toISOString()}] ${msg}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`,
  );
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function stateFile<T extends Record<string, any>>(name: string): { state: T; save(): void } {
  const file = path.join(SECRETS, name);
  const state = (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}) as T;
  return {
    state,
    save: () => writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600 }),
  };
}

export async function call(method: "GET" | "POST", url: string, token?: string, body?: unknown) {
  const r = await fetch(`${API}${url}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(method === "POST"
        ? { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }
        : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

export async function must(method: "GET" | "POST", url: string, token?: string, body?: unknown) {
  const r = await call(method, url, token, body);
  if (r.status >= 300) throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

export async function signIn(role: string): Promise<string> {
  const a = account(role);
  const ch = await must("POST", "/v1/auth/wallet/challenge", undefined, { address: a.address });
  const signature = await a.signMessage({ message: ch.message });
  return (
    await must("POST", "/v1/auth/wallet/verify", undefined, {
      challengeId: ch.challengeId,
      signature,
    })
  ).token;
}

/** Exchanges only the id and secret (a stored principal record carries other fields). */
export const principalToken = async (sp: { principalId: string; clientSecret: string }) =>
  (
    await must("POST", "/v1/auth/token", undefined, {
      principalId: sp.principalId,
      clientSecret: sp.clientSecret,
    })
  ).token as string;

export async function cli(args: string[], extra: Record<string, string>): Promise<string> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    args,
    {
      FEDORA_API_URL: API,
      QDAY_RPC_URL: chainEnv.QDAY_RPC_URL,
      CHAIN_ID: chainEnv.CHAIN_ID,
      VAULT_FACTORY_ADDRESS: chainEnv.VAULT_FACTORY_ADDRESS,
      ESCROW_ADDRESS: chainEnv.ESCROW_ADDRESS,
      EVALUATOR_ADDRESS: chainEnv.EVALUATOR_ADDRESS,
      EXPLORER_URL: chainEnv.EXPLORER_URL,
      ...extra,
    },
    { out: (l) => void out.push(l), err: (l) => void err.push(l) },
  );
  if (code !== 0) throw new Error(`fedora ${args[0]} exited ${code}: ${err.join("\n")}`);
  return out.join("\n");
}

export async function waitFor(what: string, check: () => Promise<boolean>, timeoutMs = 900_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(5000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A quick tunnel's public URL from its metrics endpoint, once public DNS has the name. */
export async function tunnelUrl(metrics: string): Promise<string> {
  let host = "";
  for (let i = 0; i < 60 && !host; i++) {
    host = await fetch(`${metrics}/quicktunnel`)
      .then((r) => r.json() as Promise<{ hostname?: string }>)
      .then((j) => j.hostname ?? "")
      .catch(() => "");
    if (!host) await sleep(2000);
  }
  if (!host) throw new Error(`no URL from the tunnel at ${metrics}`);
  const resolver = new Resolver();
  resolver.setServers(["1.1.1.1", "8.8.8.8"]);
  for (let i = 0; i < 90; i++) {
    if (
      await resolver.resolve4(host).then(
        () => true,
        () => false,
      )
    )
      break;
    await sleep(2000);
  }
  await sleep(5000);
  return `https://${host}`;
}

/** The public fields of a v2 receipt, for logs and evidence. */
export function summary(r: any) {
  return {
    jobId: r.jobId,
    status: r.status,
    path: r.outcome.settlementPath,
    verdict: r.outcome.deliveryVerdict,
    reason: r.outcome.reasonCode,
    subjectOutcome: r.outcome.subjectOutcome,
    tx: {
      funding: r.transactions.funding?.txHash,
      evidence: r.transactions.evidence?.txHash,
      settlement: r.transactions.settlement?.txHash,
    },
    claims: r.claims.map((c: any) => ({
      role: c.role,
      amount: c.allocated.display,
      claimTx: c.claimTx,
    })),
  };
}
