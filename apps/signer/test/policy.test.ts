import { fedoraVaultAbi, quoteFromAgreement, quoteToWire, quoteTypedData } from "@fedora/qday";
import { sampleDocuments, TEST_ACCOUNTS } from "@fedora/test-fixtures";
import { type Address, encodeFunctionData, erc20Abi, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { decide, type FundRequest, type SignerPolicy } from "../src/policy.ts";

/**
 * The scoped signer's policy (PRD §09 SEC-01, §15): it signs one call shape and nothing else.
 * Quotes here carry real EIP-712 provider signatures.
 */
const base = sampleDocuments().agreement;
const VAULT = base.vault as Address;
const NOW = base.quoteExpiry - 100;
const policy: SignerPolicy = {
  chainId: base.chainId,
  vault: VAULT,
  mandateIds: [base.mandateId as Hex],
  maxTotalBaseUnits: 2_000_000n,
};
const quote = quoteFromAgreement(base);

async function fundJob(q = quote, signer = TEST_ACCOUNTS.provider): Promise<FundRequest> {
  const sig = await signer.signTypedData(quoteTypedData(base.chainId, q) as never);
  return {
    chainId: base.chainId,
    to: VAULT,
    data: encodeFunctionData({ abi: fedoraVaultAbi, functionName: "fundJob", args: [q, sig] }),
    value: "0",
  };
}

describe("scoped signer policy", () => {
  it("allows a provider-signed fundJob on the configured vault, chain and mandate", async () => {
    const d = await decide(policy, await fundJob(), NOW);
    expect(d).toMatchObject({ allow: true, total: 2_000_000n });
  });

  it.each([
    [
      "withdrawAvailable",
      encodeFunctionData({ abi: fedoraVaultAbi, functionName: "withdrawAvailable", args: [1n] }),
    ],
    [
      "revokeMandate",
      encodeFunctionData({
        abi: fedoraVaultAbi,
        functionName: "revokeMandate",
        args: [base.mandateId as Hex],
      }),
    ],
    [
      "an ERC-20 approve",
      encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [TEST_ACCOUNTS.agent.address, 1n],
      }),
    ],
    [
      "an ERC-20 transfer",
      encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [TEST_ACCOUNTS.agent.address, 1n],
      }),
    ],
    ["empty calldata", "0x"],
  ])("refuses %s", async (_l, data) => {
    const d = await decide(
      policy,
      { chainId: base.chainId, to: VAULT, data: data as Hex, value: "0" },
      NOW,
    );
    expect(d).toEqual({ allow: false, reasons: ["FUNCTION_NOT_ALLOWED"] });
  });

  it("refuses another destination, chain or a native value", async () => {
    const tx = await fundJob();
    expect(await decide(policy, { ...tx, to: TEST_ACCOUNTS.agent.address }, NOW)).toMatchObject({
      allow: false,
      reasons: ["DESTINATION_NOT_ALLOWED"],
    });
    expect(await decide(policy, { ...tx, chainId: 1 }, NOW)).toMatchObject({
      reasons: ["CHAIN_NOT_ALLOWED"],
    });
    expect(await decide(policy, { ...tx, value: "1" }, NOW)).toMatchObject({
      reasons: ["NATIVE_VALUE_NOT_ALLOWED"],
    });
  });

  it("refuses other mandates, expired quotes and totals above the local cap", async () => {
    const tx = await fundJob();
    expect(
      await decide({ ...policy, mandateIds: [`0x${"ee".repeat(32)}`] }, tx, NOW),
    ).toMatchObject({
      reasons: ["MANDATE_NOT_ALLOWED"],
    });
    expect(await decide(policy, tx, Number(quote.quoteExpiry))).toMatchObject({
      reasons: ["QUOTE_EXPIRED"],
    });
    expect(await decide({ ...policy, maxTotalBaseUnits: 1_999_999n }, tx, NOW)).toMatchObject({
      reasons: ["LOCAL_CAP_EXCEEDED"],
    });
  });

  it("refuses a quote not signed by its provider, or a tampered one", async () => {
    expect(await decide(policy, await fundJob(quote, TEST_ACCOUNTS.agent), NOW)).toMatchObject({
      reasons: ["PROVIDER_SIGNATURE_INVALID"],
    });
    // Sign the honest quote, then swap the provider recipient in the calldata.
    const sig = await TEST_ACCOUNTS.provider.signTypedData(
      quoteTypedData(base.chainId, quote) as never,
    );
    const swapped = { ...quote, provider: TEST_ACCOUNTS.agent.address };
    const data = encodeFunctionData({
      abi: fedoraVaultAbi,
      functionName: "fundJob",
      args: [swapped, sig],
    });
    expect(
      await decide(policy, { chainId: base.chainId, to: VAULT, data, value: "0" }, NOW),
    ).toMatchObject({
      reasons: ["PROVIDER_SIGNATURE_INVALID"],
    });
  });

  it("binds to the caller's validated terms when given: another job or terms is refused", async () => {
    const ok = await decide(policy, { ...(await fundJob()), expect: quoteToWire(quote) }, NOW);
    expect(ok.allow).toBe(true);
    // Any single field different from what the caller validated is refused: job, terms, a party, a fee
    // or a deadline. A colluding API and provider could keep jobId and termsHash and change the rest.
    const wire = quoteToWire(quote);
    const variants: unknown[] = [
      { ...wire, jobId: `0x${"77".repeat(32)}` },
      { ...wire, termsHash: `0x${"88".repeat(32)}` },
      { ...wire, provider: TEST_ACCOUNTS.agent.address },
      { ...wire, workerFee: String(quote.workerFee - 1n) },
      { ...wire, platformFee: `${quote.platformFee}0` },
      { ...wire, deliveryDeadline: String(quote.deliveryDeadline + 1n) },
      { jobId: quote.jobId, termsHash: quote.termsHash }, // the old, partial form
      { ...wire, workerFee: "1e6" },
      null,
      "x",
    ];
    for (const e of variants) {
      const d = await decide(policy, { ...(await fundJob()), expect: e as never }, NOW);
      expect(d).toEqual({ allow: false, reasons: ["EXPECTED_TERMS_MISMATCH"] });
    }
  });

  it("refuses malformed requests", async () => {
    expect(await decide(policy, null as never, NOW)).toEqual({
      allow: false,
      reasons: ["MALFORMED_REQUEST"],
    });
    expect(
      await decide(policy, { chainId: 1, to: "0x12" as Address, data: "0x", value: "0" }, NOW),
    ).toEqual({
      allow: false,
      reasons: ["MALFORMED_REQUEST"],
    });
  });
});
