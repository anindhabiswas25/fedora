/**
 * Aevum smoke (plan Step 16) for the human-review categories research.report and content.generate, with
 * real testnet tUSD8.
 *
 *   docker run --rm --network fedora-aevum_default \
 *     -v "$PWD/.secrets/aevum:/app/.secrets/aevum" -e FEDORA_API_URL=http://api:8080 \
 *     -e VERIFIED_ORIGIN=… -e PROVIDER_ID=… fedora:devnet node apps/cli/src/live/research-content.ts
 *
 * The reviewer (ADR-012) is a testnet key generated for this run and operated by the platform team: it
 * shows the mechanism, not an independent human review. It never sends a transaction; it signs the
 * verdict typed data, and the keeper relays it.
 *
 *   R-01 / H-02  research.report: an unsupported citation is proposed REJECT, the reviewer cannot accept
 *                it and rejects on chain; a grounded report is proposed ACCEPT and the reviewer accepts
 *   CG           content.generate: a forbidden claim is proposed REJECT (FORBIDDEN_CONTENT) and rejected;
 *                an on-brief note is accepted on the reviewer's signature
 * The rejects run first: each costs the vault only the evaluator fee once its refund is claimed.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { canonicalize } from "@fedora/domain";
import { serviceVersionHash } from "@fedora/qday";
import type { ProfileVersionDocument, ServiceManifestV2 } from "@fedora/schemas";
import type { Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import {
  CONTENT_FILE,
  contentSummaryOf,
  HUMAN_REVIEW_V1,
  LAUNCH_BRIEF,
  LAUNCH_NOTE,
  LAUNCH_RIGHTS,
  RIGHTS_FILE,
} from "../../../../categories/content-generate/src/index.ts";
import {
  bundleFor,
  HARBOR_QUESTION,
  RESEARCH_SOURCE_V1,
  type ResearchReport,
  referenceReport,
  summaryOf,
} from "../../../../categories/research-report/src/index.ts";
import { profileRefOf } from "../../../../packages/plugin-sdk/src/index.ts";
import { createProvider } from "../../../../packages/provider-sdk-ts/src/index.ts";
import {
  API,
  account,
  call,
  chainEnv,
  cli,
  key,
  log,
  must,
  principalToken,
  publicClient,
  runnerEnv,
  SECRETS,
  signIn,
  stateFile,
  summary,
  waitFor,
} from "./common.ts";

const PRICE = "160000"; // 0.16 worker + Aevum fees 0.04 = 0.2 tUSD8 per job
const VERIFIED_ORIGIN = process.env.VERIFIED_ORIGIN;
const PROVIDER_ID = process.env.PROVIDER_ID;
if (!VERIFIED_ORIGIN || !PROVIDER_ID) throw new Error("set VERIFIED_ORIGIN and PROVIDER_ID");
const { state, save } = stateFile<Record<string, any>>("live-step16-review.json");
const provider = account("provider");

const RESEARCH_RUBRIC =
  "Accept only if every material claim is supported by its excerpt and conflicting figures are disclosed.";
const CONTENT_RUBRIC = "Accurate, clear and on brief; no claim the brief forbids.";

const EVIDENCE: Record<string, string> = {
  "research.report":
    "docs/release-evidence/step-9-review.md (local: research-source-v1, 16 gold cases, H-01/H-02/R-01 settled locally)",
  "content.generate":
    "docs/release-evidence/step-11-operations.md (local: human-review-v1, 13 gold cases, settled locally on the reviewer's signature)",
};

/** The run's reviewer key: generated once, owner-only, never printed. */
function ensureReviewerKey() {
  const file = path.join(SECRETS, "keys", "reviewer");
  if (!existsSync(file)) writeFileSync(file, `${generatePrivateKey()}\n`, { mode: 0o600 });
  return account("reviewer");
}

async function promoteToTestedLocal(categoryId: string) {
  const op = JSON.parse(readFileSync(path.join(SECRETS, "operator.json"), "utf8"));
  const token = await principalToken(op);
  const order = ["planned", "implemented", "tested_local"];
  let c = (await call("GET", `/v2/categories/${categoryId}`, token)).body;
  while (order.indexOf(c.status) >= 0 && order.indexOf(c.status) < 2) {
    c = await must("POST", `/v2/categories/${categoryId}/status`, token, {
      status: order[order.indexOf(c.status) + 1],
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
    riskTier: "supervised", // both categories allow only supervised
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

type Files = Record<string, { text: string; mediaType: "application/json" | "text/plain" }>;

/** A TypeScript worker delivering whatever `deliver` returns (honest or not). */
const worker = (
  svHash: Hex,
  deliver: (agreement: any) => { files: Files; summary: unknown; outputFile: string },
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
      const d = deliver(job.agreement);
      return {
        files: Object.fromEntries(
          Object.entries(d.files).map(([n, f]) => [
            n,
            { bytes: new TextEncoder().encode(f.text), mediaType: f.mediaType },
          ]),
        ),
        summary: d.summary as never,
        startedAt: t0,
        endedAt: new Date().toISOString(),
        outputFile: d.outputFile,
      };
    },
  });

const researcher = (svHash: Hex, tamper: (r: ResearchReport) => ResearchReport = (r) => r) =>
  worker(svHash, (a) => {
    const report = tamper(referenceReport(a.input));
    return {
      files: {
        "report.json": { text: canonicalize(report as never), mediaType: "application/json" },
        "sources.json": {
          text: canonicalize(bundleFor(report) as never),
          mediaType: "application/json",
        },
      },
      summary: summaryOf(report),
      outputFile: "report.json",
    };
  });

const writer = (svHash: Hex, text: string) =>
  worker(svHash, () => ({
    files: {
      [CONTENT_FILE]: { text, mediaType: "text/plain" },
      [RIGHTS_FILE]: { text: canonicalize(LAUNCH_RIGHTS as never), mediaType: "application/json" },
    },
    summary: contentSummaryOf(text),
    outputFile: CONTENT_FILE,
  }));

async function main() {
  log("chain", {
    chainId: await publicClient.getChainId(),
    block: Number(await publicClient.getBlockNumber()),
  });
  const reviewer = ensureReviewerKey();
  log("reviewer (testnet key operated by the platform team)", reviewer.address);
  await promoteToTestedLocal("research.report");
  await promoteToTestedLocal("content.generate");

  const providerToken = await signIn("provider");
  state.research ??= await publish(
    "reference-research",
    "research.report",
    ["research.report"],
    RESEARCH_SOURCE_V1,
    16,
    providerToken,
  );
  save();
  state.content ??= await publish(
    "reference-content",
    "content.generate",
    ["content.copy"],
    HUMAN_REVIEW_V1,
    13,
    providerToken,
  );
  save();
  log("service versions", { research: state.research, content: state.content });

  const customerToken = await signIn("customer");
  const reviewerToken = await signIn("reviewer");
  if (!state.mandateId) {
    const r = JSON.parse(
      await cli(
        [
          "mandate",
          "--agent",
          account("agent").address,
          "--service",
          `${state.research.svId},${state.content.svId}`,
          "--reviewer",
          reviewer.address,
          "--total",
          "0.8",
          "--per-job",
          "0.2",
          "--deposit",
          process.env.DEPOSIT ?? "0.14",
          "--days",
          "7",
          "--json",
        ],
        { FEDORA_TOKEN: customerToken, FEDORA_WALLET_KEY: key("customer") },
      ),
    );
    Object.assign(state, {
      mandateId: r.mandateId,
      vault: r.vault,
      evaluators: r.evaluators,
      mandateTxs: r.transactions,
    });
    save();
  }
  log("mandate", {
    mandateId: state.mandateId,
    vault: state.vault,
    evaluators: state.evaluators,
    transactions: state.mandateTxs,
  });
  state.agentSp ??= await must("POST", "/v1/principals", customerToken, {
    name: "step 16 review buyer agent",
    scopes: ["quotes:create", "quotes:read", "jobs:prepare", "jobs:fund", "jobs:read"],
  });
  state.providerSp ??= await must("POST", "/v1/principals", providerToken, {
    name: "step 16 review worker",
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
    svId: string,
    input: unknown,
    rubric: string,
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
          "--service",
          svId,
          "--input",
          f,
          "--max",
          "0.2",
          "--reviewer",
          reviewer.address,
          "--rubric",
          rubric,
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
  const openReview = async (jobId: Hex) => {
    let item: any;
    await waitFor(`${jobId} review opened`, async () => {
      const list = (await call("GET", "/v2/reviews?status=OPEN", reviewerToken)).body;
      item = list?.reviews?.find((r: { jobId: string }) => r.jobId === jobId);
      return !!item;
    });
    return must("GET", `/v2/reviews/${item.reviewId}`, reviewerToken);
  };
  const decide = async (
    reviewId: string,
    body: { decision: "ACCEPT" | "REJECT"; note: string },
  ) => {
    const draft = await must("POST", `/v2/reviews/${reviewId}/draft`, reviewerToken, body);
    const td = draft.typedData;
    const signature = await reviewer.signTypedData({
      ...td,
      message: { ...td.message, validUntil: BigInt(td.message.validUntil) },
    });
    return must("POST", `/v2/reviews/${reviewId}/decision`, reviewerToken, {
      record: draft.record,
      signature,
    });
  };
  const final = async (label: string, jobId: Hex, extra: Record<string, unknown>) => {
    await waitFor(
      `${label} settlement`,
      async () => {
        const r = (await call("GET", `/v2/jobs/${jobId}/receipt`, agentToken)).body;
        return r?.final === true && r.claims.length > 0 && r.claims.every((c: any) => c.paid);
      },
      1_200_000,
    );
    const r = (await call("GET", `/v2/jobs/${jobId}/receipt`, agentToken)).body;
    state.results = {
      ...(state.results ?? {}),
      [label]: {
        ...summary(r),
        evaluator: r.outcome.evaluator,
        review: r.outcome.review ?? null,
        ...extra,
      },
    };
    save();
    log(label, state.results[label]);
  };
  /** Hire, deliver, then the reviewer decides; `expectAccept` says whether acceptance is allowed. */
  const reviewed = async (
    label: string,
    w: ReturnType<typeof worker>,
    category: string,
    caps: string,
    svId: string,
    input: unknown,
    rubric: string,
    decision: { decision: "ACCEPT" | "REJECT"; note: string },
  ) => {
    if (state.results?.[label]) return log(label, "already done");
    const q = await hire(category, caps, svId, input, rubric);
    log(`${label} quote`, { quoteId: q.quoteId, evaluator: q.agreement?.evaluator });
    log(`${label} quotes`, await w.signPendingQuotes());
    await fund(q.quoteId);
    await dispatched(q.jobId);
    log(`${label} delivery`, await w.pollOnce());
    const review = await openReview(q.jobId);
    log(`${label} review`, {
      reviewId: review.reviewId,
      proposal: review.proposal,
      canAccept: review.canAccept,
    });
    // A proposed REJECT cannot be overridden: the attempt is refused before anything is signed.
    let acceptRefused: number | null = null;
    if (decision.decision === "REJECT" && review.canAccept === false) {
      acceptRefused = (
        await call("POST", `/v2/reviews/${review.reviewId}/draft`, reviewerToken, {
          decision: "ACCEPT",
          note: "Attempt to accept a proposed REJECT.",
        })
      ).status;
      log(`${label} accept attempt`, { status: acceptRefused });
    }
    const d = await decide(review.reviewId, decision);
    log(`${label} decision`, { reasonHash: d.reasonHash });
    await final(label, q.jobId, {
      proposal: review.proposal,
      acceptAttemptStatus: acceptRefused,
    });
  };

  // Rejects first (see the header).
  await reviewed(
    "R-01 unsupported citation",
    researcher(state.research.svHash, (r) => {
      const c = r.claims.find((x) => x.claimId === "c3")!;
      c.citations[0]!.excerpt = "The new deep-water berth at Quay 7 doubled the port's capacity";
      return r;
    }),
    "research.report",
    "research.report",
    state.research.svId,
    HARBOR_QUESTION,
    RESEARCH_RUBRIC,
    { decision: "REJECT", note: "Claim c3 quotes text that its source does not contain." },
  );
  await reviewed(
    "CG forbidden claim",
    writer(state.content.svHash, `${LAUNCH_NOTE}\n\nResults are guaranteed.\n`),
    "content.generate",
    "content.copy",
    state.content.svId,
    LAUNCH_BRIEF,
    CONTENT_RUBRIC,
    { decision: "REJECT", note: "The note makes a claim the brief forbids ('guaranteed')." },
  );
  await reviewed(
    "H-02 grounded report",
    researcher(state.research.svHash),
    "research.report",
    "research.report",
    state.research.svId,
    HARBOR_QUESTION,
    RESEARCH_RUBRIC,
    {
      decision: "ACCEPT",
      note: "Every material claim is supported by its excerpt; the conflicting figures are disclosed.",
    },
  );
  await reviewed(
    "CG on-brief note",
    writer(state.content.svHash, LAUNCH_NOTE),
    "content.generate",
    "content.copy",
    state.content.svId,
    LAUNCH_BRIEF,
    CONTENT_RUBRIC,
    { decision: "ACCEPT", note: "Accurate, clear and on brief." },
  );
  log("done", Object.keys(state.results));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
