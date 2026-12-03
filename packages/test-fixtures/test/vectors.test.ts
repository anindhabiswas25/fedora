import { readFileSync } from "node:fs";
import {
  domainSeparator,
  isCanonicalSignature,
  quoteFromAgreement,
  quoteTypedData,
  recoverTypedDataSigner,
  verdictTypedData,
} from "@fedora/qday";
import { encodeAbiParameters, type Hex, keccak256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { buildVectors, sampleDocuments, TEST_ACCOUNTS } from "../src/index.ts";

const vectors = JSON.parse(
  readFileSync(new URL("../typed-data-vectors/vectors.json", import.meta.url), "utf8"),
);

describe("golden vectors", () => {
  it("are reproduced exactly by the current code", async () => {
    expect(JSON.parse(JSON.stringify(await buildVectors()))).toEqual(vectors);
  });

  it("agree with an independent EIP-712 implementation (not viem hashStruct)", () => {
    const typeHash = (s: string) => keccak256(toBytes(s));
    const domainTypeHash = typeHash(
      "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)",
    );
    const manualDomain = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "uint256" },
          { type: "address" },
        ],
        [
          domainTypeHash,
          keccak256(toBytes("Fedora")),
          keccak256(toBytes("1")),
          44005n,
          vectors.domain.vault,
        ],
      ),
    );
    expect(manualDomain).toBe(vectors.domain.vaultDomainSeparator);
    expect(domainSeparator(44005, vectors.domain.vault)).toBe(manualDomain);

    const m = vectors.quote.message;
    const structHash = keccak256(
      encodeAbiParameters(
        [
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "address" },
          { type: "bytes32" },
          { type: "address" },
          { type: "address" },
          { type: "address" },
          { type: "address" },
          { type: "bytes32" },
          { type: "bytes32" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint256" },
          { type: "uint64" },
          { type: "uint64" },
          { type: "uint64" },
        ],
        [
          typeHash(vectors.typeStrings.Quote),
          m.jobId,
          m.vault,
          m.mandateId,
          m.provider,
          m.evaluator,
          m.platform,
          m.token,
          m.serviceVersionHash,
          m.termsHash,
          BigInt(m.workerFee),
          BigInt(m.evaluatorFee),
          BigInt(m.platformFee),
          BigInt(m.quoteExpiry),
          BigInt(m.deliveryDeadline),
          BigInt(m.reviewDeadline),
        ],
      ),
    );
    expect(structHash).toBe(vectors.quote.structHash);
    const digest = keccak256(`0x1901${manualDomain.slice(2)}${structHash.slice(2)}` as Hex);
    expect(digest).toBe(vectors.quote.digest);
  });

  it("recovers the expected signers", async () => {
    const docs = sampleDocuments();
    const quoteTd = quoteTypedData(44005, quoteFromAgreement(docs.agreement));
    expect(await recoverTypedDataSigner(quoteTd, vectors.quote.signature)).toBe(
      TEST_ACCOUNTS.provider.address,
    );
    const v = vectors.verdict.message;
    const verdictTd = verdictTypedData(44005, vectors.domain.escrow, {
      ...v,
      validUntil: BigInt(v.validUntil),
    });
    expect(await recoverTypedDataSigner(verdictTd, vectors.verdict.signature)).toBe(
      TEST_ACCOUNTS.evaluator.address,
    );
  });

  it("rejects malleable (high-s) signatures", async () => {
    expect(isCanonicalSignature(vectors.quote.signature)).toBe(true);
    expect(isCanonicalSignature(vectors.negative.quoteSignatureHighS)).toBe(false);
    const quoteTd = quoteTypedData(44005, quoteFromAgreement(sampleDocuments().agreement));
    await expect(
      recoverTypedDataSigner(quoteTd, vectors.negative.quoteSignatureHighS),
    ).rejects.toThrow(/non-canonical/);
  });

  it("separates domains: chain, contract and document type all change the digest", () => {
    const digests = new Set([
      vectors.quote.digest,
      vectors.negative.quoteDigestWrongChain,
      vectors.negative.quoteDigestWrongVault,
    ]);
    expect(digests.size).toBe(3);
    const d = vectors.documents;
    const commitments = new Set([
      d.serviceManifest.serviceVersionHash,
      d.agreement.termsHash,
      d.evidenceManifest.evidenceHash,
      d.verdictRecord.reasonHash,
    ]);
    expect(commitments.size).toBe(4);
  });

  it("rejects an INCONCLUSIVE decision on-chain", () => {
    const v = vectors.verdict.message;
    expect(() =>
      verdictTypedData(44005, vectors.domain.escrow, { ...v, decision: 0, validUntil: 1n }),
    ).toThrow(/ACCEPT\(1\) or REJECT\(2\)/);
  });

  it("changes termsHash when any agreement field changes", () => {
    const docs = sampleDocuments();
    const base = quoteFromAgreement(docs.agreement).termsHash;
    const changed = quoteFromAgreement({ ...docs.agreement, targetRef: "tgt_other" }).termsHash;
    expect(changed).not.toBe(base);
  });
});
