import { deliveryTypedData, evidenceHash, termsHash } from "@fedora/qday";
import type { Agreement } from "@fedora/schemas";
import { sampleDocuments } from "@fedora/test-fixtures";
import { type Address, type Hex, keccak256, recoverTypedDataAddress, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { createProvider, type JobHandler } from "../src/index.ts";

// The fixture's provider key (public by construction; test-only, never funded).
const PROVIDER_KEY = keccak256(toBytes("fedora.test-vector.provider"));
const ESCROW: Address = "0x0000000000000000000000000000000000000001";

const docs = sampleDocuments();
const future = Math.floor(Date.now() / 1000) + 600;
const base: Agreement = {
  ...docs.agreement,
  quoteExpiry: future,
  deliveryDeadline: future + 300,
  reviewDeadline: future + 900,
};

/** A fake API holding one qualification trial; records what the SDK sends back. */
function world(agreement: Agreement, patch: Record<string, unknown> = {}) {
  const sent: { path: string; body: any }[] = [];
  const fetchFake = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const reply = (status: number, body: unknown) =>
      new Response(body === null ? null : JSON.stringify(body), { status });
    if (path === "/v1/auth/token")
      return reply(201, { token: "t", expiresAt: "2999-01-01T00:00:00Z" });
    if (path === "/v1/provider/trials/lease")
      return reply(200, {
        trialId: "trial_1",
        qualificationId: "qual_1",
        attemptId: "attempt_T1",
        leaseToken: "lease-token-0123456789abcdef",
        deliveryDeadline: agreement.deliveryDeadline,
        termsHash: termsHash(agreement),
        agreement,
        target: { baseUrl: "http://127.0.0.1:9", revision: agreement.revision },
        chain: { chainId: agreement.chainId, escrow: ESCROW },
        ...patch,
      });
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    sent.push({ path, body });
    if (path === "/v1/provider/trials/trial_1/delivery")
      return reply(200, { evidenceHash: evidenceHash(body.manifest) });
    return reply(200, {});
  }) as typeof fetch;
  return { fetchFake, sent };
}

const results = new TextEncoder().encode(JSON.stringify({ observations: [] }));
const delivering: JobHandler = async () => ({
  files: { "results.json": { bytes: results, mediaType: "application/json" } },
  summary: { executed: 0, passed: 0, failed: 0, errors: 0 },
  startedAt: "2026-12-05T00:00:00.000Z",
  endedAt: "2026-12-05T00:00:01.000Z",
});

function provider(fetchFake: typeof fetch, handler: JobHandler) {
  return createProvider({
    apiUrl: "https://fedora.example.test",
    principalId: "prn_x",
    clientSecret: "fk_x",
    privateKey: PROVIDER_KEY,
    // Unreachable on purpose: a trial must never touch the chain.
    rpcUrl: "http://127.0.0.1:1",
    chainId: base.chainId,
    escrow: ESCROW,
    handler,
    fetch: fetchFake,
  });
}

describe("provider SDK qualification trials", () => {
  it("runs the handler and delivers inline with a Delivery signature, without the chain", async () => {
    const agreement = { ...base, requiredArtifacts: ["results.json"] };
    const w = world(agreement);
    const out = await provider(w.fetchFake, delivering).pollTrialOnce();
    expect(out.kind).toBe("delivered");
    const [d] = w.sent;
    expect(d?.path).toBe("/v1/provider/trials/trial_1/delivery");
    expect(d?.body.files).toEqual({ "results.json": Buffer.from(results).toString("base64") });
    expect(d?.body.manifest.attemptId).toBe("attempt_T1");
    const eh = evidenceHash(d?.body.manifest);
    const typed = deliveryTypedData(agreement.chainId, ESCROW, {
      jobId: agreement.jobId,
      termsHash: termsHash(agreement),
      evidenceHash: eh,
    }) as object;
    const signer = await recoverTypedDataAddress({
      ...typed,
      signature: d?.body.deliverySignature as Hex,
    } as never);
    expect(signer.toLowerCase()).toBe(agreement.provider.toLowerCase());
  });

  it("refuses a trial that names another provider, chain or escrow, before running anything", async () => {
    let ran = false;
    const handler: JobHandler = async (j) => {
      ran = true;
      return delivering(j);
    };
    const other = { ...base, provider: "0x00000000000000000000000000000000000000b0" as Address };
    const w = world(other, { chain: { chainId: base.chainId + 1, escrow: ESCROW } });
    const out = await provider(w.fetchFake, handler).pollTrialOnce();
    expect(out).toEqual({
      kind: "refused",
      trialId: "trial_1",
      reasons: ["NOT_OUR_JOB", "CHAIN_MISMATCH"],
    });
    expect(ran).toBe(false);
    expect(w.sent.map((x) => x.path)).toEqual(["/v1/provider/trials/trial_1/refuse"]);
  });

  it("passes the handler's own refusal through", async () => {
    const w = world(base);
    const out = await provider(w.fetchFake, async () => ({
      refuse: ["UNKNOWN_SUITE"],
    })).pollTrialOnce();
    expect(out).toEqual({ kind: "refused", trialId: "trial_1", reasons: ["UNKNOWN_SUITE"] });
    expect(w.sent[0]?.body).toEqual({ reasons: ["UNKNOWN_SUITE"] });
  });

  it("refuses when the terms hash does not match the agreement", async () => {
    const w = world(base, { termsHash: `0x${"ab".repeat(32)}` });
    const out = await provider(w.fetchFake, delivering).pollTrialOnce();
    expect(out).toMatchObject({ kind: "refused", reasons: ["TERMS_HASH_MISMATCH"] });
  });
});
