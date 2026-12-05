import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sha256Label } from "@fedora/domain";
import { jobEscrowAbi } from "@fedora/qday";
import { createPublicClient, createWalletClient, defineChain, type Hex, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { connect } from "../db.ts";
import { bootstrapPlatform } from "./bootstrap.ts";

/**
 * Step 3 localnet demo: the customer side of the exit gate. Run it while the API is up on the localnet
 * and the external provider (providers/external-example, run from a copy outside this repo) is polling.
 *
 *   1. the platform qualification runner (apps/evaluator, Step 4) qualifies the provider: real gold-case
 *      trials, recorded counts and a signed Agent Passport
 *   2. owner signs in, registers a target, prepares a mandate and signs it on-chain; the API syncs it
 *   3. a scoped agent principal requests a quote; the external provider signs it
 *   4. the agent sends fundJob and the escrow shows the job FUNDED
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const API = process.env.FEDORA_API ?? "http://127.0.0.1:8080";
const env = Object.fromEntries(
  readFileSync(path.join(ROOT, ".localnet/env"), "utf8")
    .split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => l.split("=") as [string, string]),
);
const wallets = JSON.parse(readFileSync(path.join(ROOT, ".secrets/wallets.json"), "utf8")).wallets;
const chain = defineChain({
  id: Number(env.CHAIN_ID),
  name: "Fedora localnet",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [env.QDAY_RPC_URL!] } },
});
const pc = createPublicClient({ chain, transport: http() });
const owner = privateKeyToAccount(wallets.owner.privateKey);
const agent = privateKeyToAccount(wallets.agent.privateKey);
const log = (step: string, detail: unknown = "") =>
  console.log(
    `\n== ${step}`,
    typeof detail === "string" ? detail : JSON.stringify(detail, null, 2),
  );
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(method: "GET" | "POST", p: string, token: string | null, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (method === "POST" && token) headers["idempotency-key"] = randomUUID();
  const res = await fetch(`${API}/v1${p}`, {
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as any;
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function signIn(account: typeof owner) {
  const ch = await api("POST", "/auth/wallet/challenge", null, { address: account.address });
  const signature = await account.signMessage({ message: ch.message });
  return (
    await api("POST", "/auth/wallet/verify", null, { challengeId: ch.challengeId, signature })
  ).token as string;
}

async function send(account: typeof owner, tx: { to: Hex; data: Hex; description: string }) {
  const w = createWalletClient({ account, chain, transport: http() });
  const hash = await w.sendTransaction({ to: tx.to, data: tx.data, value: 0n });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`reverted: ${tx.description}`);
  console.log(`   ${tx.description}\n     tx ${hash}`);
  return hash;
}

// 1. Qualification: the real Step 4 runner, as its own process (the evaluator app depends on this one).
const sql = connect(
  process.env.DATABASE_URL ?? "postgres://fedora:fedora-local-only@127.0.0.1:55432/fedora",
  { max: 1 },
);
const runner = await bootstrapPlatform(sql, "localnet-demo-runner");
await sql.end();
const platformToken = (
  await api("POST", "/auth/token", null, {
    principalId: runner.principalId,
    clientSecret: runner.clientSecret,
  })
).token;
log("waiting for a provider to request qualification (start providers/external-example)");
let pending: any[] = [];
for (let i = 0; i < 120 && pending.length === 0; i++) {
  pending = (await api("GET", "/qualifications?status=QUALIFYING", platformToken)).data;
  if (pending.length === 0) await sleep(1000);
}
if (pending.length === 0) throw new Error("no qualification request arrived");
const run = spawnSync(process.execPath, [path.join(ROOT, "apps/evaluator/src/cli/qualify.ts")], {
  env: {
    ...process.env,
    FEDORA_API_URL: API,
    PLATFORM_TOKEN: platformToken,
    ASSESSOR_PRIVATE_KEY: wallets.platform.privateKey,
  },
  stdio: "inherit",
});
if (run.status !== 0) throw new Error("qualification runner failed");
log("qualification run by the platform runner", pending.map((q) => q.id).join(", "));

// 2. Customer authority.
const ownerToken = await signIn(owner);
const me = await api("GET", "/me", ownerToken);
if (!me.memberships.some((m: any) => m.kind === "customer")) {
  await api("POST", "/organizations", ownerToken, { name: "Localnet Customer", kind: "customer" });
}
const target = await api("POST", "/targets", ownerToken, {
  name: "staging fixture (Step 4 builds the real fixture app)",
  baseUrl: "https://staging.localnet.test",
  revision: sha256Label("staging-app@localnet"),
  dataClass: "public",
  suites: [
    { suiteId: "api-suite-v1", suiteHash: sha256Label("api-suite-v1"), profile: "api-replay-v1" },
  ],
});
log("target approved", target.id);
let services: any[] = [];
for (let i = 0; i < 60 && services.length === 0; i++) {
  services = (await api("GET", "/services?capability=api_validation", ownerToken)).data;
  if (services.length === 0) await sleep(1000);
}
const svc = services[0];
if (!svc) throw new Error("the provider never published its version");
log(
  "eligible services (ranked)",
  services
    .map((s) => `${s.rank}. ${s.serviceVersionId} ${s.provider.name} ${s.priceBaseUnits}`)
    .join("\n"),
);

const now = Math.floor(Date.now() / 1000);
const prep = await api("POST", "/mandates/prepare", ownerToken, {
  ownerAddress: owner.address,
  agentAddress: agent.address,
  validUntil: now + 7 * 86_400,
  maxJobDuration: 900,
  totalCap: "20000000",
  dailyCap: "10000000",
  perJobCap: "2000000",
  depositBaseUnits: "4000000",
  allowedServiceVersionIds: [svc.serviceVersionId],
});
log("owner signs the prepared mandate transactions", `${prep.transactions.length} transactions`);
for (const tx of prep.transactions) await send(owner, tx);
const synced = await api("POST", `/mandates/${prep.id}/sync`, ownerToken);
log("mandate synced from chain", {
  id: synced.id,
  status: synced.status,
  mandateId: synced.mandateId,
});

// 3. Scoped agent requests a quote; the external provider signs it.
const principal = await api("POST", "/principals", ownerToken, {
  name: "localnet buyer agent",
  scopes: ["quotes:create", "quotes:read", "jobs:prepare"],
});
const agentToken = (
  await api("POST", "/auth/token", null, {
    principalId: principal.principalId,
    clientSecret: principal.clientSecret,
  })
).token;
const quote = await api("POST", "/quotes", agentToken, {
  serviceVersionId: svc.serviceVersionId,
  targetRef: target.id,
  suiteId: "api-suite-v1",
  mandateId: synced.mandateId,
  maxTotalBaseUnits: "2000000",
  requiredEvaluation: "api-replay-v1",
});
log("quote requested (202)", {
  quoteId: quote.quoteId,
  jobId: quote.jobId,
  termsHash: quote.termsHash,
  totals: quote.totals,
});
let q = quote;
for (let i = 0; i < 60 && q.status === "PENDING_SIGNATURE"; i++) {
  await sleep(1000);
  q = await api("GET", `/quotes/${quote.quoteId}`, agentToken);
}
if (q.status !== "SIGNED") throw new Error(`quote is ${q.status}`);
log("quote signed by the external provider", {
  signature: q.signature,
  provider: q.recipients.provider,
});

// 4. Fund on-chain.
const job = await api("POST", "/jobs/prepare", agentToken, {
  quoteId: q.quoteId,
  mandateId: synced.mandateId,
});
const fundTx = await send(agent, job.transaction);
const onChain = (await pc.readContract({
  address: env.ESCROW_ADDRESS as Hex,
  abi: jobEscrowAbi,
  functionName: "getJob",
  args: [q.jobId],
})) as { status: number; termsHash: Hex };
log("escrow state", {
  jobId: q.jobId,
  status: onChain.status === 1 ? "FUNDED" : onChain.status,
  termsHash: onChain.termsHash,
  fundTx,
});
if (onChain.status !== 1 || onChain.termsHash !== q.termsHash)
  throw new Error("escrow does not hold the quoted job");
console.log("\nSTEP 3 LOCALNET DEMO PASSED");
