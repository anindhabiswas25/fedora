import { readFile } from "node:fs/promises";
import type { IntentV2, QuoteV2 } from "@fedora/buyer-sdk";
import { parseTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import type { Hex } from "viem";
import { type Ctx, client, flag, need, tusd8, UsageError } from "./support.ts";

/** `fedora categories`: the service categories and whether each can be hired now (evidence-based status). */
export async function categories(ctx: Ctx) {
  const c = await client(ctx);
  const r = await c.v2.categories(ctx.flags.hireable ? { hireable: true } : {});
  if (ctx.json) return void ctx.io.out(JSON.stringify(r.data, null, 2));
  for (const k of r.data) {
    const mark = k.hireable ? "hireable" : "not hireable";
    ctx.io.out(
      `${k.categoryId}  ${k.status} (${mark}, ${k.hireableServiceVersions} service version(s))`,
    );
    for (const cap of k.capabilities) ctx.io.out(`    ${cap.capabilityId}`);
  }
}

const list = (v: string | undefined) =>
  v
    ? v
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : undefined;

/** Builds the intent from flags. Deterministic: nothing is inferred from free text here. */
async function intentFrom(ctx: Ctx): Promise<IntentV2> {
  const capabilities = list(need(ctx, "capability"));
  if (!capabilities?.length) throw new UsageError("--capability needs at least one capability id");
  const inputFile = need(ctx, "input");
  let input: Record<string, unknown>;
  try {
    input = JSON.parse(await readFile(inputFile, "utf8"));
  } catch (e) {
    throw new UsageError(`--input ${inputFile}: ${(e as Error).message}`);
  }
  const acceptanceFile = flag(ctx, "acceptance");
  const acceptance = acceptanceFile ? JSON.parse(await readFile(acceptanceFile, "utf8")) : {};
  const dataClass = (flag(ctx, "data-class") ?? "public") as IntentV2["dataClass"];
  if (!["public", "internal", "confidential", "restricted"].includes(dataClass))
    throw new UsageError("--data-class is public, internal, confidential or restricted");
  const modes = list(flag(ctx, "assurance"));
  const category = flag(ctx, "category");
  const service = flag(ctx, "service");
  const profile = flag(ctx, "profile");
  // Human review (ADR-012): the named reviewer's wallet becomes the evaluator of record.
  const reviewer = flag(ctx, "reviewer");
  const rubric = flag(ctx, "rubric");
  if (!!reviewer !== !!rubric) throw new UsageError("--reviewer and --rubric go together");
  if (reviewer && !/^0x[0-9a-fA-F]{40}$/.test(reviewer))
    throw new UsageError("--reviewer is an address");
  return {
    type: "fedora.intent",
    schemaVersion: "2.0",
    ...(category ? { categoryId: category } : {}),
    requiredCapabilities: capabilities,
    ...(profile ? { requiredProfileId: profile } : {}),
    ...(modes ? { requiredAssuranceModes: modes } : {}),
    ...(service ? { serviceVersionId: service } : {}),
    input,
    acceptance,
    dataClass,
    maxTotalBaseUnits: parseTokenAmount(
      need(ctx, "max", "FEDORA_MAX_TOTAL"),
      TUSD8_DECIMALS,
    ).toString(),
    maxDurationSeconds: Number(flag(ctx, "max-seconds") ?? 900),
    mandateId: need(ctx, "mandate", "FEDORA_MANDATE_ID") as Hex,
    ...(reviewer && rubric ? { review: { reviewer: reviewer as Hex, rubric } } : {}),
  };
}

function printQuoteV2(ctx: Ctx, q: QuoteV2) {
  if (ctx.json) return void ctx.io.out(JSON.stringify(q, null, 2));
  ctx.io.out(`Quote ${q.quoteId}  ${q.status}`);
  ctx.io.out(`  job        ${q.jobId}`);
  ctx.io.out(`  service    ${q.serviceVersionId}  (${q.categoryId} / ${q.capability})`);
  ctx.io.out(`  profile    ${q.profile.id}@${q.profile.version}  ${q.profile.hash}`);
  ctx.io.out(
    `  total      ${tusd8(q.totals.total)}  (provider ${tusd8(q.totals.provider)}, evaluator ${tusd8(q.totals.evaluator)}, platform ${tusd8(q.totals.platform)})`,
  );
  ctx.io.out(
    `  deadlines  delivery ${new Date(q.deliveryDeadline * 1000).toISOString()}, review ${new Date(q.reviewDeadline * 1000).toISOString()} (chain time)`,
  );
  for (const l of q.assuranceLimitations) ctx.io.out(`  limitation ${l}`);
}

/**
 * `fedora hire`: any enabled category. --dry-run only normalizes the intent and shows every eligible and
 * excluded service with its reasons; otherwise a fixed quote is requested and (by default) awaited.
 */
export async function hire(ctx: Ctx) {
  const c = await client(ctx);
  const intent = await intentFrom(ctx);
  if (ctx.flags["dry-run"]) {
    const n = await c.v2.normalizeIntent(intent);
    if (ctx.json) return void ctx.io.out(JSON.stringify(n, null, 2));
    ctx.io.out(`Category ${n.categoryId}; ranked by ${n.rankedBy}`);
    for (const note of n.notes) ctx.io.out(`  note: ${note}`);
    for (const e of n.eligible)
      ctx.io.out(
        `  eligible  ${e.serviceVersionId}  ${e.provider.name}${e.provider.firstParty ? " (first-party)" : ""}  ${tusd8(e.totalBaseUnits)}  ${e.profile.id}@${e.profile.version}`,
      );
    for (const x of n.excluded)
      ctx.io.out(`  excluded  ${x.serviceVersionId}: ${x.reasons.join("; ")}`);
    return n.eligible.length > 0 ? 0 : 3;
  }
  let q = await c.v2.requestQuote(intent);
  if (q.status === "PENDING_SIGNATURE" && !ctx.flags["no-wait"]) {
    if (!ctx.json)
      ctx.io.out(`Quote ${q.quoteId} requested; waiting for the provider's signature...`);
    q = await c.v2.waitForSignedQuote(q.quoteId, {
      timeoutMs: Number(flag(ctx, "timeout") ?? 120) * 1000,
    });
  }
  printQuoteV2(ctx, q);
  if (!ctx.json && q.status === "SIGNED") ctx.io.out(`Next: fedora fund --quote ${q.quoteId}`);
}
