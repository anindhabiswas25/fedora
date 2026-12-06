/**
 * Step 7 on QDay Aevum (44005): compute.batch (C-01) and data.retrieve (D-03) with real testnet tUSD8.
 *
 *   docker run --rm --network fedora-aevum_default --network-alias live \
 *     -v "$PWD/.secrets/aevum:/app/.secrets/aevum" -e FEDORA_API_URL=http://api:8080 \
 *     -e PROVIDER_TUNNEL=http://provider-tunnel:2000 -e VERIFIED_ORIGIN=… -e PROVIDER_ID=… \
 *     fedora:devnet node apps/cli/src/live/deterministic.ts
 *
 *   C-01  an honest Python computation is accepted; a wrong one is rejected on chain
 *   D-03  an unlicensed source is refused before quoting; an honest Python retrieval of signed records
 *         from a public HTTPS source (quick tunnel to the synthetic source) is accepted; a stale record is
 *         rejected on chain
 */
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ProfileVersionDocument, ServiceManifestV2 } from "@fedora/schemas";
import { createWalletClient, type Hex, http } from "viem";
import { generatePrivateKey } from "viem/accounts";
import {
  COMPUTE_REPLAY_V1,
  outputsOf,
  runComputation,
  SALES_BY_REGION,
} from "../../../../categories/compute-batch/src/index.ts";
import {
  DATA_PROVENANCE_V1,
  EU_PRICES,
  type ProvenanceInput,
  retrieve,
  startSyntheticSource,
  summaryOf,
  syntheticPrices,
} from "../../../../categories/data-retrieve/src/index.ts";
import { profileRefOf } from "../../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../../packages/provider-sdk-ts/src/index.ts";
import {
  API,
  account,
  call,
  chain,
  chainEnv,
  cli,
  key,
  log,
  must,
  principalToken,
  publicClient,
  ROOT,
  runnerEnv,
  signIn,
  stateFile,
  summary,
  tunnelUrl,
  waitFor,
} from "./common.ts";

const PRICE = "160000"; // 0.16 worker + Aevum fees 0.04 = 0.2 tUSD8 per job
const VERIFIED_ORIGIN = process.env.VERIFIED_ORIGIN;
const PROVIDER_ID = process.env.PROVIDER_ID;
if (!VERIFIED_ORIGIN || !PROVIDER_ID) throw new Error("set VERIFIED_ORIGIN and PROVIDER_ID");
const { state, save } = stateFile<Record<string, any>>("live-step7.json");
const provider = account("provider");

async function publish(
  slug: string,
  categoryId: string,
  caps: string[],
  d: ProfileVersionDocument,
  cases: number,
  token: string,
) {
  const profile = profileRefOf(d);
  const svc = await must("POST", "/v2/services", token, { slug, categoryId });
  const m: ServiceManifestV2 = {
    type: "fedora.service-manifest",
    schemaVersion: "2.0",
    serviceId: svc.id,
    version: "1.0.0",
    providerId: PROVIDER_ID as string,
    categoryId,
    capabilities: caps,
    profiles: [profile],
    inputSchemaRef: d.schemas.input,
    outputSchemaRef: d.schemas.output,
    runtime: { tier: "external", endpoint: `${VERIFIED_ORIGIN}/jobs` },
    riskTier: "low",
    pricing: { mode: "fixed_job", token: chainEnv.TOKEN_ADDRESS as Hex, baseUnits: PRICE },
    limits: { maxRuntimeSeconds: 60, maxConcurrency: 2 },
    dataPolicy: { maxClass: "public", retentionDays: 7, trainingAllowed: false },
    payoutAddress: provider.address,
    modelConfigDeclared: null,
  };
  const v = await must("POST", `/v2/services/${svc.id}/versions`, token, {
    manifest: m,
    signature: await provider.signMessage({ message: { raw: serviceVersionHash(m) } }),
  });
  const q = await must(
    "POST",
    `/v2/service-versions/${v.id}/qualifications?profileId=${profile.id}`,
    token,
  );
  await must(
    "POST",
    `/v2/qualifications/${q.id}/result`,
    await principalToken({
      principalId: runnerEnv.FEDORA_PRINCIPAL_ID as string,
      clientSecret: runnerEnv.FEDORA_CLIENT_SECRET as string,
    }),
    {
      status: "QUALIFIED",
      profile,
      goldSetHash: d.qualification.goldSetHash,
      report: { cases, repeats: 2, trials: cases * 2, validDeliveries: cases * 2 },
    },
  );
  const pub = await must("POST", `/v2/service-versions/${v.id}/publish`, token);
  if (!pub.hireable) throw new Error(`not hireable: ${pub.notHireableReason}`);
  return { svId: v.id as string, svHash: v.serviceVersionHash as Hex };
}

function python(script: string, svHash: Hex): Promise<{ quotes: any; job: any }> {
  return new Promise((resolve, reject) => {
    execFile(
      "python3",
      ["-I", path.join(ROOT, script)],
      {
        encoding: "utf8",
        timeout: 300_000,
        env: {
          PATH: process.env.PATH ?? "",
          FEDORA_API: API,
          PRINCIPAL_ID: state.providerSp.principalId,
          CLIENT_SECRET: state.providerSp.clientSecret,
          PROVIDER_KEY: key("provider"),
          RPC_URL: chainEnv.QDAY_RPC_URL as string,
          CHAIN_ID: chainEnv.CHAIN_ID as string,
          ESCROW: chainEnv.ESCROW_ADDRESS as string,
          QUOTE_PRICES: JSON.stringify({ [svHash]: PRICE }),
        },
      },
      (e, out, err) =>
        e
          ? reject(new Error(`${e.message}\n${err}`))
          : resolve(JSON.parse(out.trim().split("\n").pop()!)),
    );
  });
}

const cheat = (
  svHash: Hex,
  deliver: (agreement: any) => { file: string; body: unknown; summary: Record<string, unknown> },
) =>
  createProvider({
    apiUrl: API,
    principalId: state.providerSp.principalId,
    clientSecret: state.providerSp.clientSecret,
    privateKey: key("provider"),
    rpcUrl: chainEnv.QDAY_RPC_URL as string,
    chainId: Number(chainEnv.CHAIN_ID),
    escrow: chainEnv.ESCROW_ADDRESS as Hex,
    apiVersion: "2.0",
    quotes: { serviceVersions: { [svHash]: PRICE } },
    handler: async (job) => {
      const d = deliver(job.agreement);
      return {
        files: {
          [d.file]: {
            bytes: new TextEncoder().encode(canonicalize(d.body)),
            mediaType: "application/json",
          },
        },
        summary: d.summary as never,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        outputFile: d.file,
      };
    },
  });

async function main() {
  log("chain", {
    chainId: await publicClient.getChainId(),
    block: Number(await publicClient.getBlockNumber()),
  });
  const providerToken = await signIn("provider");
  state.compute ??= await publish(
    "reference-compute",
    "compute.batch",
    ["compute.statistics", "compute.aggregate"],
    COMPUTE_REPLAY_V1,
    14,
    providerToken,
  );
  state.retrieve ??= await publish(
    "reference-retrieve",
    "data.retrieve",
    ["data.retrieve"],
    DATA_PROVENANCE_V1,
    15,
    providerToken,
  );
  save();
  log("service versions", { compute: state.compute, retrieve: state.retrieve });

  const customerToken = await signIn("customer");
  if (!state.mandateId) {
    const r = JSON.parse(
      await cli(
        [
          "mandate",
          "--agent",
          account("agent").address,
          "--service",
          `${state.compute.svId},${state.retrieve.svId}`,
          "--total",
          "0.8",
          "--per-job",
          "0.2",
          "--deposit",
          process.env.DEPOSIT ?? "0",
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
    name: "step 7 buyer agent",
    scopes: ["quotes:create", "quotes:read", "jobs:prepare", "jobs:fund", "jobs:read"],
  });
  state.providerSp ??= await must("POST", "/v1/principals", providerToken, {
    name: "step 7 reference worker",
    scopes: ["provider:jobs", "provider:quotes:sign"],
  });
  // A testnet-only signing key for the synthetic source (kept in the owner-only state file, never printed).
  state.sourceKey ??= generatePrivateKey();
  save();
  const agentToken = await principalToken(state.agentSp);
  const buyerEnv = {
    FEDORA_TOKEN: agentToken,
    FEDORA_WALLET_KEY: key("agent"),
    FEDORA_MANDATE_ID: state.mandateId,
    VAULT_ADDRESS: state.vault,
    FEDORA_MAX_PER_JOB: "0.2",
  };
  const dir = await mkdtemp(path.join(tmpdir(), "fedora-live-"));
  const hire = async (
    category: string,
    caps: string,
    profile: string,
    svId: string,
    input: unknown,
  ) => {
    const f = path.join(dir, `${crypto.randomUUID()}.json`);
    await writeFile(f, JSON.stringify(input));
    return JSON.parse(
      await cli(
        [
          "hire",
          "--category",
          category,
          "--capability",
          caps,
          "--profile",
          profile,
          "--service",
          svId,
          "--input",
          f,
          "--max",
          "0.2",
          "--no-wait",
          "--json",
        ],
        buyerEnv,
      ),
    );
  };
  const fund = async (quoteId: string) =>
    log(
      "fund",
      JSON.parse(await cli(["fund", "--quote", quoteId, "--no-wait", "--json"], buyerEnv)),
    );
  const dispatched = (jobId: Hex) =>
    waitFor(`${jobId} dispatch`, async () => {
      const j = (await call("GET", `/v2/jobs/${jobId}`, agentToken)).body;
      return (
        !!j?.status &&
        (j.dispatch === "DISPATCHED" || !["FUNDED", "FUNDING_PENDING"].includes(j.status))
      );
    });
  const final = async (label: string, jobId: Hex) => {
    await waitFor(
      `${label} settlement`,
      async () => {
        const r = (await call("GET", `/v2/jobs/${jobId}/receipt`, agentToken)).body;
        return r?.final === true && r.claims.length > 0 && r.claims.every((c: any) => c.paid);
      },
      1_200_000,
    );
    const r = (await call("GET", `/v2/jobs/${jobId}/receipt`, agentToken)).body;
    state.results = { ...(state.results ?? {}), [label]: summary(r) };
    save();
    log(label, summary(r));
  };
  const wallet = createWalletClient({
    account: provider,
    chain,
    transport: http(chainEnv.QDAY_RPC_URL),
  });
  const submit = async (tx: { to: Hex; data: Hex }) => {
    if (tx.to.toLowerCase() !== chainEnv.ESCROW_ADDRESS?.toLowerCase())
      throw new Error("submit is not to the escrow");
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: 0n });
    if ((await publicClient.waitForTransactionReceipt({ hash })).status !== "success")
      throw new Error(`reverted ${hash}`);
    return hash;
  };
  /** One job by a Python reference provider. */
  const honest = async (
    label: string,
    script: string,
    sv: { svId: string; svHash: Hex },
    category: string,
    caps: string,
    profile: string,
    input: unknown,
  ) => {
    if (state.results?.[label]) return log(label, "already done");
    const q = await hire(category, caps, profile, sv.svId, input);
    log(`${label} quote`, q.quoteId);
    log(`${label} quotes`, (await python(script, sv.svHash)).quotes);
    await fund(q.quoteId);
    await dispatched(q.jobId);
    const round = await python(script, sv.svHash);
    if (round.job.kind !== "delivered") throw new Error(`${label}: ${JSON.stringify(round.job)}`);
    log(`${label} delivered by the Python provider`, { submitTx: await submit(round.job.submit) });
    await final(label, q.jobId);
  };
  /** One job by a dishonest TypeScript worker. */
  const dishonest = async (
    label: string,
    worker: ReturnType<typeof cheat>,
    sv: { svId: string },
    category: string,
    caps: string,
    profile: string,
    input: unknown,
  ) => {
    if (state.results?.[label]) return log(label, "already done");
    const q = await hire(category, caps, profile, sv.svId, input);
    log(`${label} quote`, q.quoteId);
    log(`${label} quotes`, await worker.signPendingQuotes());
    await fund(q.quoteId);
    await dispatched(q.jobId);
    log(`${label} dishonest delivery`, await worker.pollOnce());
    await final(label, q.jobId);
  };

  // C-01
  await honest(
    "C-01 honest",
    "providers/reference-compute/provider.py",
    state.compute,
    "compute.batch",
    "compute.aggregate",
    "compute-replay-v1",
    SALES_BY_REGION,
  );
  await dishonest(
    "C-01 wrong computation",
    cheat(state.compute.svHash, (a) => {
      const r = runComputation(a.input);
      (r.results as any).groups[0].sums.amount = "0.00";
      return {
        file: "results.json",
        body: r,
        summary: { computation: r.computation, inputRows: r.inputRows, outputs: outputsOf(r) },
      };
    }),
    state.compute,
    "compute.batch",
    "compute.aggregate",
    "compute-replay-v1",
    SALES_BY_REGION,
  );

  // D-03: a public HTTPS source (the provider tunnel publishes this container's port 7070).
  const now = Math.floor(Date.now() / 1000);
  const source = await startSyntheticSource(
    "acme-prices",
    state.sourceKey,
    { price: syntheticPrices(now) },
    { host: "0.0.0.0", port: 7070 },
  );
  const publicUrl = await tunnelUrl(process.env.PROVIDER_TUNNEL ?? "http://provider-tunnel:2000");
  log("synthetic source", { url: publicUrl, sourceKey: source.address });
  const input: ProvenanceInput = {
    ...EU_PRICES,
    sources: [
      {
        sourceId: "acme-prices",
        baseUrl: publicUrl,
        license: "synthetic",
        sourceKey: source.address,
      },
    ],
  };
  const unlicensed = await call("POST", "/v2/quotes", agentToken, {
    type: "fedora.intent",
    schemaVersion: "2.0",
    categoryId: "data.retrieve",
    requiredCapabilities: ["data.retrieve"],
    serviceVersionId: state.retrieve.svId,
    input: {
      ...input,
      sources: [{ ...input.sources[0], sourceId: "scraped-shop", license: "unknown" }],
    },
    acceptance: {},
    dataClass: "public",
    maxTotalBaseUnits: "200000",
    maxDurationSeconds: 900,
    mandateId: state.mandateId,
  });
  state.results = {
    ...(state.results ?? {}),
    "D-03 unlicensed": { status: unlicensed.status, code: unlicensed.body?.code },
  };
  save();
  log("D-03 unlicensed source", state.results["D-03 unlicensed"]);
  await honest(
    "D-03 honest",
    "providers/reference-data-retrieve/provider.py",
    state.retrieve,
    "data.retrieve",
    "data.retrieve",
    "data-provenance-v1",
    input,
  );
  await dishonest(
    "D-03 stale record",
    cheat(state.retrieve.svHash, (a) => {
      const everything = { ...a.input, query: { ...a.input.query, maxAgeSeconds: 31_536_000 } };
      const d = retrieve(everything, { "acme-prices": source.records.price! }, a.deliveryDeadline);
      return { file: "dataset.json", body: d, summary: summaryOf(d.records) };
    }),
    state.retrieve,
    "data.retrieve",
    "data.retrieve",
    "data-provenance-v1",
    input,
  );
  await source.close();
  log("done", Object.keys(state.results));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
