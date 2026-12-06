/**
 * Aevum smoke (plan Step 16) for operations.monitor and documents.extract, with real testnet tUSD8.
 *
 *   docker run --rm --network fedora-aevum_default --network-alias live \
 *     -v "$PWD/.secrets/aevum:/app/.secrets/aevum" -e FEDORA_API_URL=http://api:8080 \
 *     -e FIXTURE_TUNNEL=http://fixture-tunnel:2000 -e VERIFIED_ORIGIN=… -e PROVIDER_ID=… \
 *     fedora:devnet node apps/cli/src/live/monitor-documents.ts
 *
 *   DOC-01  an honest Python extraction of a synthetic invoice is accepted (no payment to the vendor);
 *           a wrong total is rejected on chain (WRONG_TOTAL)
 *   MC      an honest check of the public staging fixture is accepted with its real finding; a report
 *           made outside the agreed window is rejected on chain (CHECK_NOT_PERFORMED)
 *
 * Before hiring, the catalog operator moves each category planned → implemented → tested_local, citing the
 * local evidence (step 9 and step 11 reports). The run itself is the evidence for tested_aevum, which is
 * recorded afterwards, not here.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ProfileVersionDocument, ServiceManifestV2 } from "@fedora/schemas";
import { createWalletClient, type Hex, http } from "viem";
import {
  DOCUMENT_GROUNDING_V1,
  type Extraction,
  extractionInput,
  extractionSummaryOf,
  honestExtraction,
  INVOICES,
} from "../../../../categories/documents-extract/src/index.ts";
import { runCheck } from "../../../../categories/operations-monitor/src/host.ts";
import {
  checkSetHashOf,
  HEALTH_CHECKS,
  MONITOR_CHECK_V1,
  monitorSummaryOf,
} from "../../../../categories/operations-monitor/src/index.ts";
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
  SECRETS,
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
const { state, save } = stateFile<Record<string, any>>("live-step16.json");
const provider = account("provider");
const chainNow = async () => Number((await publicClient.getBlock()).timestamp);

const EVIDENCE: Record<string, string> = {
  "operations.monitor":
    "docs/release-evidence/step-11-operations.md (local: monitor-check-v1, 12 gold cases, settled locally)",
  "documents.extract":
    "docs/release-evidence/step-9-review.md (local: document-grounding-v1, 21 gold cases, DOC-01 settled locally)",
};

/** Moves a category one evidenced step at a time up to tested_local (never past local evidence). */
async function promoteToTestedLocal(categoryId: string) {
  const op = JSON.parse(readFileSync(path.join(SECRETS, "operator.json"), "utf8"));
  const token = await principalToken(op);
  const order = ["planned", "implemented", "tested_local"];
  let c = (await call("GET", `/v2/categories/${categoryId}`, token)).body;
  while (order.indexOf(c.status) >= 0 && order.indexOf(c.status) < 2) {
    const next = order[order.indexOf(c.status) + 1];
    c = await must("POST", `/v2/categories/${categoryId}/status`, token, {
      status: next,
      evidence: EVIDENCE[categoryId],
    });
    log("category status", { categoryId, status: c.status });
  }
}

async function publish(
  slug: string,
  categoryId: string,
  caps: string[],
  d: ProfileVersionDocument,
  cases: number,
  token: string,
  riskTier: "low" | "supervised",
  /** A service created by an earlier, interrupted run (slugs are unique per provider). */
  existingServiceId?: string,
) {
  const profile = profileRefOf(d);
  const svc = existingServiceId
    ? { id: existingServiceId }
    : await must("POST", "/v2/services", token, { slug, categoryId });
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
    riskTier,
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

/** A TypeScript worker delivering whatever `deliver` returns (honest or not). */
const worker = (
  svHash: Hex,
  deliver: (job: any) => Promise<{ file: string; body: unknown; summary: Record<string, unknown> }>,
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
      const t0 = new Date().toISOString();
      const d = await deliver(job);
      return {
        files: {
          [d.file]: {
            bytes: new TextEncoder().encode(canonicalize(d.body as never)),
            mediaType: "application/json",
          },
        },
        summary: d.summary as never,
        startedAt: t0,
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
  await promoteToTestedLocal("operations.monitor");
  await promoteToTestedLocal("documents.extract");

  const providerToken = await signIn("provider");
  state.monitor ??= await publish(
    "reference-monitor",
    "operations.monitor",
    ["monitor.endpoint-check"],
    MONITOR_CHECK_V1,
    12,
    providerToken,
    "low",
  );
  save();
  state.documents ??= await publish(
    "reference-documents",
    "documents.extract",
    ["document.extract-fields"],
    DOCUMENT_GROUNDING_V1,
    21,
    providerToken,
    "supervised", // the category allows only supervised
    state.documentsServiceId,
  );
  save();
  log("service versions", { monitor: state.monitor, documents: state.documents });

  // The public staging fixture, as the customer's approved monitoring target.
  const customerToken = await signIn("customer");
  const fixtureUrl = await tunnelUrl(process.env.FIXTURE_TUNNEL ?? "http://fixture-tunnel:2000");
  if (state.target?.baseUrl !== fixtureUrl) {
    const rev = (await (await fetch(`${fixtureUrl}/__fixture/revision`)).json()) as {
      revision: string;
    };
    const t = await must("POST", "/v2/targets", customerToken, {
      name: "staging fixture (public tunnel)",
      baseUrl: fixtureUrl,
      revision: rev.revision,
      dataClass: "public",
      suites: [
        {
          suiteId: HEALTH_CHECKS.id,
          suiteHash: checkSetHashOf(HEALTH_CHECKS),
          profile: "monitor-check-v1",
        },
      ],
    });
    state.target = { id: t.id, baseUrl: fixtureUrl };
    save();
  }
  log("target", state.target);

  if (!state.mandateId) {
    const r = JSON.parse(
      await cli(
        [
          "mandate",
          "--agent",
          account("agent").address,
          "--service",
          `${state.monitor.svId},${state.documents.svId}`,
          "--total",
          "0.8",
          "--per-job",
          "0.2",
          "--deposit",
          process.env.DEPOSIT ?? "0.2",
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
    name: "step 16 buyer agent",
    scopes: ["quotes:create", "quotes:read", "jobs:prepare", "jobs:fund", "jobs:read"],
  });
  state.providerSp ??= await must("POST", "/v1/principals", providerToken, {
    name: "step 16 reference worker",
    scopes: ["provider:jobs", "provider:quotes:sign"],
  });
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
  const viaWorker = async (
    label: string,
    w: ReturnType<typeof worker>,
    sv: { svId: string },
    category: string,
    caps: string,
    profile: string,
    input: unknown,
  ) => {
    if (state.results?.[label]) return log(label, "already done");
    const q = await hire(category, caps, profile, sv.svId, input);
    log(`${label} quote`, q.quoteId);
    log(`${label} quotes`, await w.signPendingQuotes());
    await fund(q.quoteId);
    await dispatched(q.jobId);
    log(`${label} delivery`, await w.pollOnce());
    await final(label, q.jobId);
  };

  // DOC-01: honest Python extraction, then a wrong total.
  if (!state.results?.["DOC-01 honest"]) {
    const q = await hire(
      "documents.extract",
      "document.extract-fields",
      "document-grounding-v1",
      state.documents.svId,
      extractionInput(INVOICES.clean),
    );
    log("DOC-01 honest quote", q.quoteId);
    log(
      "DOC-01 honest quotes",
      (await python("providers/reference-documents/provider.py", state.documents.svHash)).quotes,
    );
    await fund(q.quoteId);
    await dispatched(q.jobId);
    const round = await python("providers/reference-documents/provider.py", state.documents.svHash);
    if (round.job.kind !== "delivered") throw new Error(`DOC-01: ${JSON.stringify(round.job)}`);
    const wallet = createWalletClient({
      account: provider,
      chain,
      transport: http(chainEnv.QDAY_RPC_URL),
    });
    const tx = round.job.submit as { to: Hex; data: Hex };
    if (tx.to.toLowerCase() !== chainEnv.ESCROW_ADDRESS?.toLowerCase())
      throw new Error("submit is not to the escrow");
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: 0n });
    if ((await publicClient.waitForTransactionReceipt({ hash })).status !== "success")
      throw new Error(`reverted ${hash}`);
    log("DOC-01 delivered by the Python provider", { submitTx: hash });
    await final("DOC-01 honest", q.jobId);
  }
  await viaWorker(
    "DOC-01 wrong total",
    worker(state.documents.svHash, async (job) => {
      const e: Extraction = honestExtraction(job.agreement.input);
      e.fields.total!.value = "187.49";
      return { file: "extraction.json", body: e, summary: extractionSummaryOf(e) };
    }),
    state.documents,
    "documents.extract",
    "document.extract-fields",
    "document-grounding-v1",
    extractionInput(INVOICES.clean),
  );

  // MC: the planned time is the chain's now; the honest worker checks inside the window.
  const plannedAt = await chainNow();
  const monitorInput = {
    targetRef: state.target.id,
    checkSet: HEALTH_CHECKS,
    checkSetHash: checkSetHashOf(HEALTH_CHECKS),
    plannedAt,
    windowSeconds: 7200,
  };
  const check = (late: boolean) =>
    worker(state.monitor.svHash, async (job) => {
      const now = late ? job.agreement.input.plannedAt - 3600 : await chainNow();
      const r = await runCheck(job.target.baseUrl, job.agreement.input.checkSet, now, false);
      return { file: "report.json", body: r, summary: monitorSummaryOf(r) };
    });
  await viaWorker(
    "MC honest",
    check(false),
    state.monitor,
    "operations.monitor",
    "monitor.endpoint-check",
    "monitor-check-v1",
    monitorInput,
  );
  await viaWorker(
    "MC outside the window",
    check(true),
    state.monitor,
    "operations.monitor",
    "monitor.endpoint-check",
    "monitor-check-v1",
    monitorInput,
  );
  log("done", Object.keys(state.results));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
