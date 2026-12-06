/**
 * Step 6 on QDay Aevum (44005): data.transform end to end with real testnet tUSD8 on the deployed contracts.
 *
 *   VERIFIED_ORIGIN=… PROVIDER_ID=… node apps/cli/src/live/data-transform.ts   (compose.aevum.yaml up)
 *
 *   D-01  the Python reference provider signs, transforms, delivers; the evaluator accepts; claims are paid
 *   D-02  a worker that drops a row is rejected on chain: evaluator fee paid, the rest refunded to the vault
 *
 * Keys are read from .secrets/aevum/keys (never printed); the customer's mandate and every funding
 * transaction go through the CLI's checked paths (fedora mandate, fedora hire, fedora fund). Progress and
 * public results (ids, transaction hashes) go to stdout; resumable state to .secrets/aevum/live-v2.json.
 * Testnet tokens have no value.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ServiceManifestV2 } from "@fedora/schemas";
import { createPublicClient, createWalletClient, defineChain, type Hex, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  CUSTOMERS,
  DATA_TRANSFORM_V1,
  runRecipe,
  toCsv,
} from "../../../../categories/data-transform/src/index.ts";
import { profileRefOf } from "../../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../../packages/provider-sdk-ts/src/index.ts";
import { runCli } from "../main.ts";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const SECRETS = path.join(ROOT, ".secrets/aevum");
const STATE_FILE = path.join(SECRETS, "live-v2.json");
const API = process.env.FEDORA_API_URL ?? "http://127.0.0.1:8090";
const PRICE = "160000"; // 0.16 tUSD8; with the Aevum fees (0.025 + 0.015) 0.2 per job
const PROFILE = profileRefOf(DATA_TRANSFORM_V1);

const env = Object.fromEntries(
  readFileSync(path.join(SECRETS, "chain.env"), "utf8")
    .split("\n")
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
) as Record<string, string>;
const key = (role: string) => readFileSync(path.join(SECRETS, "keys", role), "utf8").trim() as Hex;
const runnerEnv = Object.fromEntries(
  readFileSync(path.join(SECRETS, "runner.env"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const VERIFIED_ORIGIN = process.env.VERIFIED_ORIGIN;
const PROVIDER_ID = process.env.PROVIDER_ID;
if (!VERIFIED_ORIGIN || !PROVIDER_ID)
  throw new Error(
    "set VERIFIED_ORIGIN and PROVIDER_ID (the registered provider and its proved origin)",
  );

const chain = defineChain({
  id: Number(env.CHAIN_ID),
  name: "aevum",
  nativeCurrency: { name: "QDAY", symbol: "QDAY", decimals: 18 },
  rpcUrls: { default: { http: [env.QDAY_RPC_URL as string] } },
});
const pc = createPublicClient({ chain, transport: http(env.QDAY_RPC_URL) });
const provider = privateKeyToAccount(key("provider"));
const agent = privateKeyToAccount(key("agent"));
const customer = privateKeyToAccount(key("customer"));

type State = Record<string, any>;
const state: State = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
const log = (msg: string, data?: unknown) =>
  console.log(
    `[${new Date().toISOString()}] ${msg}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`,
  );
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(method: "GET" | "POST", url: string, token?: string, body?: unknown) {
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
async function must(
  method: "GET" | "POST",
  url: string,
  token?: string,
  body?: unknown,
  ok = [200, 201, 202],
) {
  const r = await call(method, url, token, body);
  if (!ok.includes(r.status))
    throw new Error(`${method} ${url} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

async function signIn(account: ReturnType<typeof privateKeyToAccount>): Promise<string> {
  const ch = await must("POST", "/v1/auth/wallet/challenge", undefined, {
    address: account.address,
  });
  const signature = await account.signMessage({ message: ch.message });
  return (
    await must("POST", "/v1/auth/wallet/verify", undefined, {
      challengeId: ch.challengeId,
      signature,
    })
  ).token;
}

async function cli(args: string[], extra: Record<string, string>): Promise<string> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    args,
    {
      FEDORA_API_URL: API,
      QDAY_RPC_URL: env.QDAY_RPC_URL,
      CHAIN_ID: env.CHAIN_ID,
      VAULT_FACTORY_ADDRESS: env.VAULT_FACTORY_ADDRESS,
      ESCROW_ADDRESS: env.ESCROW_ADDRESS,
      EVALUATOR_ADDRESS: env.EVALUATOR_ADDRESS,
      EXPLORER_URL: env.EXPLORER_URL,
      ...extra,
    },
    { out: (l) => void out.push(l), err: (l) => void err.push(l) },
  );
  if (code !== 0) throw new Error(`fedora ${args[0]} exited ${code}: ${err.join("\n")}`);
  return out.join("\n");
}

const job = async (jobId: Hex, token: string) =>
  (await call("GET", `/v2/jobs/${jobId}`, token)).body;
async function waitFor(what: string, check: () => Promise<boolean>, timeoutMs = 600_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(5000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function pythonProvider(sp: { principalId: string; clientSecret: string }): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(
      "python3",
      ["-I", path.join(ROOT, "providers/reference-data-transform/provider.py")],
      {
        encoding: "utf8",
        timeout: 300_000,
        env: {
          PATH: process.env.PATH ?? "",
          FEDORA_API: API,
          PRINCIPAL_ID: sp.principalId,
          CLIENT_SECRET: sp.clientSecret,
          PROVIDER_KEY: key("provider"),
          RPC_URL: env.QDAY_RPC_URL as string,
          CHAIN_ID: env.CHAIN_ID as string,
          ESCROW: env.ESCROW_ADDRESS as string,
          QUOTE_PRICES: JSON.stringify({ [state.svHash]: PRICE }),
        },
      },
      (e, stdout, stderr) =>
        e
          ? reject(new Error(`${e.message}\n${stderr}`))
          : resolve(JSON.parse(stdout.trim().split("\n").pop()!)),
    );
  });
}

async function main() {
  log("chain", { chainId: await pc.getChainId(), block: Number(await pc.getBlockNumber()) });
  const providerToken = await signIn(provider);

  // 1. Provider: a v2 data.transform service version, qualified and published.
  if (!state.svId) {
    state.serviceId ??= (
      await must("POST", "/v2/services", providerToken, {
        slug: "reference-transform",
        categoryId: "data.transform",
      })
    ).id;
    save();
    const m: ServiceManifestV2 = {
      type: "fedora.service-manifest",
      schemaVersion: "2.0",
      serviceId: state.serviceId,
      version: "1.0.0",
      providerId: PROVIDER_ID as string,
      categoryId: "data.transform",
      capabilities: ["csv.normalize", "csv.deduplicate"],
      profiles: [PROFILE],
      inputSchemaRef: DATA_TRANSFORM_V1.schemas.input,
      outputSchemaRef: DATA_TRANSFORM_V1.schemas.output,
      runtime: { tier: "external", endpoint: `${VERIFIED_ORIGIN}/jobs` },
      riskTier: "low",
      pricing: { mode: "fixed_job", token: env.TOKEN_ADDRESS as Hex, baseUnits: PRICE },
      limits: { maxRuntimeSeconds: 60, maxConcurrency: 2 },
      dataPolicy: { maxClass: "public", retentionDays: 7, trainingAllowed: false },
      payoutAddress: provider.address,
      modelConfigDeclared: null,
    };
    const v = await must("POST", `/v2/services/${state.serviceId}/versions`, providerToken, {
      manifest: m,
      signature: await provider.signMessage({ message: { raw: serviceVersionHash(m) } }),
    });
    const q = await must(
      "POST",
      `/v2/service-versions/${v.id}/qualifications?profileId=${PROFILE.id}`,
      providerToken,
    );
    const runner = (
      await must("POST", "/v1/auth/token", undefined, {
        principalId: runnerEnv.FEDORA_PRINCIPAL_ID,
        clientSecret: runnerEnv.FEDORA_CLIENT_SECRET,
      })
    ).token;
    const g = DATA_TRANSFORM_V1.qualification;
    await must("POST", `/v2/qualifications/${q.id}/result`, runner, {
      status: "QUALIFIED",
      profile: PROFILE,
      goldSetHash: g.goldSetHash,
      report: { cases: 16, repeats: 2, trials: 32, validDeliveries: 32 },
    });
    const pub = await must("POST", `/v2/service-versions/${v.id}/publish`, providerToken);
    if (!pub.hireable) throw new Error(`not hireable: ${pub.notHireableReason}`);
    Object.assign(state, { svId: v.id, svHash: v.serviceVersionHash });
    save();
  }
  log("service version", { svId: state.svId, serviceVersionHash: state.svHash });

  // 2. Customer: a capped on-chain mandate for this version only (checked by the CLI before signing).
  const customerToken = await signIn(customer);
  if (!state.mandateId) {
    const r = JSON.parse(
      await cli(
        [
          "mandate",
          "--agent",
          agent.address,
          "--service",
          state.svId,
          "--total",
          "0.4",
          "--per-job",
          "0.2",
          "--deposit",
          process.env.DEPOSIT ?? "0.4",
          "--days",
          "7",
          "--json",
        ],
        { FEDORA_TOKEN: customerToken, FEDORA_WALLET_KEY: key("customer") },
      ),
    );
    Object.assign(state, { mandateId: r.mandateId, vault: r.vault, mandateTxs: r.transactions });
    save();
  }
  log("mandate", {
    mandateId: state.mandateId,
    vault: state.vault,
    transactions: state.mandateTxs,
  });

  state.agentSp ??= await must("POST", "/v1/principals", customerToken, {
    name: "data.transform buyer agent",
    scopes: ["quotes:create", "quotes:read", "jobs:prepare", "jobs:fund", "jobs:read"],
  });
  state.providerSp ??= await must("POST", "/v1/principals", providerToken, {
    name: "reference transform worker",
    scopes: ["provider:jobs", "provider:quotes:sign"],
  });
  save();
  const agentToken = (
    await must("POST", "/v1/auth/token", undefined, {
      principalId: state.agentSp.principalId,
      clientSecret: state.agentSp.clientSecret,
    })
  ).token;
  const buyerEnv = {
    FEDORA_TOKEN: agentToken,
    FEDORA_WALLET_KEY: key("agent"),
    FEDORA_MANDATE_ID: state.mandateId,
    VAULT_ADDRESS: state.vault,
    FEDORA_MAX_PER_JOB: "0.2",
  };
  const dir = await mkdtemp(path.join(tmpdir(), "fedora-live-"));
  const input = path.join(dir, "customers.json");
  await writeFile(input, JSON.stringify(CUSTOMERS));
  const hire = async () =>
    JSON.parse(
      await cli(
        [
          "hire",
          "--category",
          "data.transform",
          "--capability",
          "csv.normalize,csv.deduplicate",
          "--profile",
          "data-transform-v1",
          "--service",
          state.svId,
          "--input",
          input,
          "--max",
          "0.2",
          "--no-wait",
          "--json",
        ],
        buyerEnv,
      ),
    );
  const fund = async (quoteId: string) =>
    cli(["fund", "--quote", quoteId, "--no-wait", "--json"], buyerEnv);

  // 3. D-01: the Python reference provider.
  if (!state.d01?.done) {
    if (!state.d01?.jobId) {
      const q = await hire();
      state.d01 = { quoteId: q.quoteId, jobId: q.jobId };
      save();
      log("D-01 quote", state.d01);
    }
    const jobId = state.d01.jobId as Hex;
    let j = await job(jobId, agentToken);
    if (!j || j.status === undefined || (j.status === "FUNDING_PENDING" && !j.chain?.fundedTx)) {
      const signed = await pythonProvider(state.providerSp);
      log("D-01 python provider quotes", signed.quotes);
      log("D-01 fund", JSON.parse(await fund(state.d01.quoteId)));
    }
    await waitFor("D-01 dispatch", async () => {
      j = await job(jobId, agentToken);
      // Dispatched, or already past funding (a resumed run).
      return (
        !!j?.status &&
        (j.dispatch === "DISPATCHED" || !["FUNDED", "FUNDING_PENDING"].includes(j.status))
      );
    });
    if (j.status === "FUNDED") {
      const round = await pythonProvider(state.providerSp);
      if (round.job.kind !== "delivered")
        throw new Error(`python provider: ${JSON.stringify(round.job)}`);
      const wallet = createWalletClient({
        account: provider,
        chain,
        transport: http(env.QDAY_RPC_URL),
      });
      const tx = round.job.submit;
      if (tx.to.toLowerCase() !== env.ESCROW_ADDRESS?.toLowerCase())
        throw new Error("submit is not to the escrow");
      const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: 0n });
      const rc = await pc.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error(`submit reverted ${hash}`);
      log("D-01 delivered and submitted by the Python provider", {
        evidenceHash: round.job.evidenceHash,
        submitTx: hash,
      });
    }
    await waitFor(
      "D-01 settlement and claims",
      async () => {
        const r = (await call("GET", `/v2/jobs/${jobId}/receipt`, agentToken)).body;
        return r?.final === true && r.claims.length > 0 && r.claims.every((c: any) => c.paid);
      },
      1_200_000,
    );
    state.d01.done = true;
    state.d01.receipt = (await call("GET", `/v2/jobs/${jobId}/receipt`, agentToken)).body;
    save();
  }
  log("D-01 receipt", summary(state.d01.receipt));

  // 4. D-02: a worker that drops a row.
  if (!state.d02?.done) {
    const cheat = createProvider({
      apiUrl: API,
      principalId: state.providerSp.principalId,
      clientSecret: state.providerSp.clientSecret,
      privateKey: key("provider"),
      rpcUrl: env.QDAY_RPC_URL as string,
      chainId: Number(env.CHAIN_ID),
      escrow: env.ESCROW_ADDRESS as Hex,
      apiVersion: "2.0",
      quotes: { serviceVersions: { [state.svHash]: PRICE } },
      handler: async (jb) => {
        const h = runRecipe(jb.agreement.input as never);
        const rows = h.rows.slice(1);
        const report = { ...h.report, outputRows: rows.length };
        const enc = (x: string) => new TextEncoder().encode(x);
        return {
          files: {
            "output.csv": { bytes: enc(toCsv(h.header, rows)), mediaType: "text/plain" },
            "mapping.json": { bytes: enc(canonicalize(h.mapping)), mediaType: "application/json" },
            "report.json": { bytes: enc(canonicalize(report)), mediaType: "application/json" },
          },
          summary: {
            inputRows: report.inputRows,
            outputRows: report.outputRows,
            duplicates: report.duplicates,
            invalid: report.invalid,
          },
          startedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          outputFile: "report.json",
        };
      },
    });
    if (!state.d02?.jobId) {
      const q = await hire();
      state.d02 = { quoteId: q.quoteId, jobId: q.jobId };
      save();
      log("D-02 quote", state.d02);
      log("D-02 quotes signed", await cheat.signPendingQuotes());
      log("D-02 fund", JSON.parse(await fund(q.quoteId)));
    }
    const jobId = state.d02.jobId as Hex;
    let j: any;
    await waitFor("D-02 dispatch", async () => {
      j = await job(jobId, agentToken);
      return (
        !!j?.status &&
        (j.dispatch === "DISPATCHED" || !["FUNDED", "FUNDING_PENDING"].includes(j.status))
      );
    });
    if (j.status === "FUNDED") log("D-02 dishonest delivery", await cheat.pollOnce());
    await waitFor(
      "D-02 settlement and claims",
      async () => {
        const r = (await call("GET", `/v2/jobs/${jobId}/receipt`, agentToken)).body;
        return r?.final === true && r.claims.length > 0 && r.claims.every((c: any) => c.paid);
      },
      1_200_000,
    );
    state.d02.done = true;
    state.d02.receipt = (await call("GET", `/v2/jobs/${jobId}/receipt`, agentToken)).body;
    save();
  }
  log("D-02 receipt", summary(state.d02.receipt));
}

function summary(r: any) {
  return {
    jobId: r.jobId,
    status: r.status,
    path: r.outcome.settlementPath,
    verdict: r.outcome.deliveryVerdict,
    reason: r.outcome.reasonCode,
    subjectOutcome: r.outcome.subjectOutcome,
    profile: r.outcome.profile,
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

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
