import { randomSalt } from "@fedora/domain";
import { API_HEALTHY_V1, API_SUITE_V1, buildEvidence, type Suite } from "@fedora/profiles";
import { jobEscrowAbi, quoteFromAgreement, quoteTypedData, reasonHash } from "@fedora/qday";
import { executeJob, RUNNER } from "@fedora/reference-api";
import type { Agreement, EvidenceManifest } from "@fedora/schemas";
import { type RunningFixture, startFixture } from "@fedora/staging-app";
import { type Address, encodeFunctionData, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createChain } from "../../api/src/chain.ts";
import { type Role, type Stack, startStack } from "../../api/test-integration/harness.ts";
import {
  type Evaluation,
  evaluate,
  networkTarget,
  qualificationAgreement,
  readSubmittedJob,
  revisionProbe,
  settleCalldata,
  signVerdict,
} from "../src/index.ts";

/**
 * Step 4 exit gate on a private Anvil chain with the real contracts:
 *   T-EV01  valid report → ACCEPT (NO_DEFECT_FOUND) → settle → provider, evaluator, platform paid
 *   T-EV02  honest defect report → ACCEPT (DEFECT_FOUND) and paid; fabricated pass → REJECT, refund
 *   T-EV03  drift → INCONCLUSIVE, nothing signed, job stays SUBMITTED, then expiry refunds the vault
 * The evaluator reads the on-chain job itself and replays the suite against the live fixture.
 */
let s: Stack;
let fixture: RunningFixture;
let vault: Address;
const mandateId = randomSalt();

const TOTAL = 2_000_000n; // 1.6 worker + 0.25 evaluator + 0.15 platform (tUSD8 base units)

async function chainNow(): Promise<number> {
  return Number((await s.publicClient.getBlock()).timestamp);
}

async function warp(seconds: number) {
  await s.publicClient.request({ method: "evm_increaseTime" as never, params: [seconds] as never });
  await s.publicClient.request({ method: "evm_mine" as never, params: [] as never });
}

const escrowTx = (data: Hex, description: string) => ({
  chainId: 31337,
  to: s.escrow,
  data,
  value: "0" as const,
  description,
});

async function job(jobId: Hex) {
  return s.publicClient.readContract({
    address: s.escrow,
    abi: jobEscrowAbi,
    functionName: "getJob",
    args: [jobId],
  });
}
async function claimable(jobId: Hex, who: Address) {
  return s.publicClient.readContract({
    address: s.escrow,
    abi: jobEscrowAbi,
    functionName: "claimable",
    args: [jobId, who],
  });
}

/** Forms the agreement for this chain, has the provider sign the quote, and the agent fund it. */
async function fund(suite: Suite): Promise<Agreement> {
  const now = await chainNow();
  const agreement: Agreement = {
    ...qualificationAgreement(suite, fixture.revision, now),
    chainId: 31337,
    token: s.token,
    vault,
    mandateId,
    provider: s.accounts.providerP.address,
    evaluator: s.accounts.evaluator.address,
    platform: s.accounts.platform.address,
  };
  const q = quoteFromAgreement(agreement);
  const typed = quoteTypedData(31337, q);
  const sig = await s.accounts.providerP.signTypedData!(typed as never);
  const chain = createChain(s.config, s.publicClient);
  await s.send("agentA", chain.fundJobTx(q, sig));
  expect((await job(agreement.jobId)).status).toBe(1); // FUNDED
  return agreement;
}

async function submit(agreement: Agreement, evidenceHash: Hex) {
  await s.send(
    "providerP",
    escrowTx(
      encodeFunctionData({
        abi: jobEscrowAbi,
        functionName: "submit",
        args: [agreement.jobId, evidenceHash],
      }),
      "submit evidence",
    ),
  );
  expect((await job(agreement.jobId)).status).toBe(2); // SUBMITTED
}

/** The evaluator process: on-chain read, independent replay, verdict. */
async function evaluateOnChain(
  agreement: Agreement,
  delivery: { manifest: unknown; files: Record<string, Uint8Array> },
): Promise<Evaluation> {
  const read = await readSubmittedJob(
    s.publicClient,
    s.escrow,
    agreement,
    s.accounts.evaluator.address,
  );
  if (!read.ok) throw new Error(`job not evaluable: ${read.reason}`);
  return evaluate({
    agreement,
    onChain: read.job,
    manifest: delivery.manifest,
    files: delivery.files,
    target: networkTarget({
      baseUrl: fixture.baseUrl,
      allowPrivate: true,
      probeRevision: revisionProbe(fixture.baseUrl),
    }),
    now: await chainNow(),
  });
}

/** Signs with the evaluator key; a different account relays it (anyone may). */
async function settle(e: Evaluation, relayer: Role = "platform") {
  const signed = await signVerdict({
    record: e.record,
    chainId: 31337,
    escrow: s.escrow,
    privateKey: s.accounts.evaluator.privateKey,
  });
  await s.send(relayer, escrowTx(settleCalldata(signed), "settle verdict"));
  return signed;
}

async function honestRun(agreement: Agreement) {
  const res = await executeJob({ agreement, baseUrl: fixture.baseUrl, allowPrivate: true });
  if (res.kind !== "delivered") throw new Error(`provider refused: ${res.reasons.join(",")}`);
  return res.bundle;
}

beforeAll(async () => {
  s = await startStack();
  fixture = await startFixture();
  const chain = createChain(s.config, s.publicClient);
  await s.send("ownerA", chain.createVaultTx());
  vault = await chain.predictVault(s.accounts.ownerA.address);
  await s.send("ownerA", chain.approveTx(vault, 20_000_000n));
  await s.send("ownerA", chain.depositTx(vault, 20_000_000n));
  const now = BigInt(await chainNow());
  await s.send(
    "ownerA",
    chain.createMandateTx(vault, mandateId, {
      agent: s.accounts.agentA.address,
      validFrom: now - 10n,
      validUntil: now + 7n * 86400n,
      maxJobDuration: 3600n,
      totalCap: 20_000_000n,
      dailyCap: 20_000_000n,
      perJobCap: 5_000_000n,
    }),
  );
  const svh = qualificationAgreement(API_HEALTHY_V1, fixture.revision, 0).serviceVersionHash;
  await s.send(
    "ownerA",
    chain.setAllowedTx(
      vault,
      mandateId,
      svh,
      s.accounts.providerP.address,
      s.accounts.evaluator.address,
    ),
  );
});

afterAll(async () => {
  await fixture?.close();
  await s?.stop();
});

describe("T-EV01: valid report", () => {
  it("is accepted with NO_DEFECT_FOUND and pays provider, evaluator and platform", async () => {
    const a = await fund(API_HEALTHY_V1);
    const bundle = await honestRun(a);
    await submit(a, bundle.evidenceHash);

    const e = await evaluateOnChain(a, bundle);
    expect(e.decision).toBe("ACCEPT");
    expect(e.record.subjectOutcome).toBe("NO_DEFECT_FOUND");
    expect(e.record.checks.map((c) => [c.check, c.result])).toEqual([
      ["integrity", "pass"],
      ["scope", "pass"],
      ["completeness", "pass"],
      ["drift", "pass"],
      ["replay", "pass"],
    ]);

    const signed = await settle(e);
    const j = await job(a.jobId);
    expect(j.status).toBe(3); // COMPLETED
    expect(j.reasonHash).toBe(reasonHash(e.record));
    expect(signed.reasonHash).toBe(j.reasonHash);
    expect(await claimable(a.jobId, s.accounts.providerP.address)).toBe(1_600_000n);
    expect(await claimable(a.jobId, s.accounts.evaluator.address)).toBe(250_000n);
    expect(await claimable(a.jobId, s.accounts.platform.address)).toBe(150_000n);
    expect(await claimable(a.jobId, vault)).toBe(0n);

    // Pull-based payout reaches the provider.
    await s.send(
      "providerP",
      escrowTx(
        encodeFunctionData({
          abi: jobEscrowAbi,
          functionName: "claim",
          args: [a.jobId, s.accounts.providerP.address],
        }),
        "claim",
      ),
    );
    expect(await claimable(a.jobId, s.accounts.providerP.address)).toBe(0n);
  });
});

describe("T-EV02: honest defect report paid, fabricated pass detected", () => {
  it("pays an honest report that found defects (ACCEPT + DEFECT_FOUND)", async () => {
    const a = await fund(API_SUITE_V1);
    const bundle = await honestRun(a);
    expect(bundle.manifest.summary).toEqual({ executed: 7, passed: 4, failed: 2, errors: 1 });
    await submit(a, bundle.evidenceHash);

    const e = await evaluateOnChain(a, bundle);
    expect(e.decision).toBe("ACCEPT");
    expect(e.record.subjectOutcome).toBe("DEFECT_FOUND");
    await settle(e);
    expect((await job(a.jobId)).status).toBe(3);
    expect(await claimable(a.jobId, s.accounts.providerP.address)).toBe(1_600_000n);
  });

  it("rejects a self-consistent report that claims every test passed, refunding the vault", async () => {
    const a = await fund(API_SUITE_V1);
    const honest = await honestRun(a);
    const lies = honest.results.observations.map((o) => {
      const t = API_SUITE_V1.tests.find((x) => x.testId === o.testId);
      return {
        ...o,
        outcome: "PASS" as const,
        status: t?.expectStatus ?? 200,
        error: null,
        schemaValid: t?.schema ? true : null,
      };
    });
    const forged = buildEvidence({
      agreement: a,
      suite: API_SUITE_V1,
      attemptId: "attempt_forged",
      observations: lies,
      observedRevision: a.revision,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      runner: RUNNER,
      commitmentSalt: randomSalt(),
    });
    expect(forged.manifest.summary.failed).toBe(0);
    await submit(a, forged.evidenceHash);

    const e = await evaluateOnChain(a, forged);
    expect(e.decision).toBe("REJECT");
    expect(e.record.reasonCode).toBe("REPLAY_MISMATCH");
    expect(e.record.subjectOutcome).toBe("NOT_ASSESSED");
    expect(e.record.checks.find((c) => c.check === "replay")?.detail).toMatch(
      /orders.*profile.*report/,
    );

    await settle(e);
    expect((await job(a.jobId)).status).toBe(4); // REJECTED
    expect(await claimable(a.jobId, s.accounts.providerP.address)).toBe(0n);
    expect(await claimable(a.jobId, s.accounts.evaluator.address)).toBe(250_000n);
    expect(await claimable(a.jobId, vault)).toBe(1_750_000n);
  });

  it("rejects bytes that differ from the on-chain commitment (integrity)", async () => {
    const a = await fund(API_HEALTHY_V1);
    const bundle = await honestRun(a);
    await submit(a, bundle.evidenceHash);
    const tampered = {
      manifest: { ...bundle.manifest, attemptId: "attempt_other" } as EvidenceManifest,
      files: bundle.files,
    };
    const e = await evaluateOnChain(a, tampered);
    expect(e.decision).toBe("REJECT");
    expect(e.record.reasonCode).toBe("INTEGRITY_MISMATCH");
    await settle(e);
    expect((await job(a.jobId)).status).toBe(4);
  });
});

describe("T-EV03: drift → INCONCLUSIVE → bounded retry → expiry", () => {
  it("keeps a drifted job off-chain and lets it expire into a full refund", async () => {
    const a = await fund(API_HEALTHY_V1);
    const bundle = await honestRun(a);
    await submit(a, bundle.evidenceHash);
    fixture.setVariant("rev-2"); // unannounced deploy during review
    try {
      const first = await evaluateOnChain(a, bundle);
      expect(first.decision).toBe("INCONCLUSIVE");
      expect(first.record.reasonCode).toBe("ENVIRONMENT_DRIFT");
      await expect(
        signVerdict({
          record: first.record,
          chainId: 31337,
          escrow: s.escrow,
          privateKey: s.accounts.evaluator.privateKey,
        }),
      ).rejects.toThrow(/never signed/);

      // Bounded retry inside the review window: still drifted, still no verdict.
      await warp(300);
      const retry = await evaluateOnChain(a, bundle);
      expect(retry.decision).toBe("INCONCLUSIVE");
      expect((await job(a.jobId)).status).toBe(2); // still SUBMITTED, nothing was settled

      // Too early to expire.
      await expect(
        s.send(
          "platform",
          escrowTx(
            encodeFunctionData({ abi: jobEscrowAbi, functionName: "expire", args: [a.jobId] }),
            "expire",
          ),
        ),
      ).rejects.toThrow();

      await warp(a.reviewDeadline - (await chainNow()) + 1);
      // Anyone may expire after the review deadline; the vault gets everything back.
      await s.send(
        "ownerB",
        escrowTx(
          encodeFunctionData({ abi: jobEscrowAbi, functionName: "expire", args: [a.jobId] }),
          "expire",
        ),
      );
      expect((await job(a.jobId)).status).toBe(5); // EXPIRED
      expect(await claimable(a.jobId, vault)).toBe(TOTAL);
      expect(await claimable(a.jobId, s.accounts.providerP.address)).toBe(0n);
      expect(await claimable(a.jobId, s.accounts.evaluator.address)).toBe(0n);
    } finally {
      fixture.setVariant("rev-1");
    }
  });

  it("a transient outage abstains first, then a retry within the window reaches a paid verdict", async () => {
    const a = await fund(API_HEALTHY_V1);
    const bundle = await honestRun(a);
    await submit(a, bundle.evidenceHash);
    fixture.setDown(true);
    let first: Evaluation;
    try {
      first = await evaluateOnChain(a, bundle);
    } finally {
      fixture.setDown(false);
    }
    expect(first.decision).toBe("INCONCLUSIVE");
    const retry = await evaluateOnChain(a, bundle);
    expect(retry.decision).toBe("ACCEPT");
    await settle(retry);
    expect((await job(a.jobId)).status).toBe(3);
  });

  it("the evaluator refuses a job that names a different evaluator", async () => {
    const a = await fund(API_HEALTHY_V1);
    const bundle = await honestRun(a);
    await submit(a, bundle.evidenceHash);
    const read = await readSubmittedJob(s.publicClient, s.escrow, a, s.accounts.providerQ.address);
    expect(read).toMatchObject({ ok: false, reason: "WRONG_EVALUATOR" });
    const wrongTerms = await readSubmittedJob(
      s.publicClient,
      s.escrow,
      { ...a, price: { ...a.price, worker: "1" } },
      s.accounts.evaluator.address,
    );
    expect(wrongTerms).toMatchObject({ ok: false, reason: "TERMS_MISMATCH" });
  });
});
