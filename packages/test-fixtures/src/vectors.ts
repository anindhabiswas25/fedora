import { canonicalize, settlementAllocation, sha256Label } from "@fedora/domain";
import {
  allowedTupleHash,
  deliveryTypedData,
  domainSeparator,
  evidenceHash,
  quoteFromAgreement,
  quoteTypedData,
  reasonHash,
  serviceVersionHash,
  TUSD8,
  termsHash,
  typedDataDigest,
  typedDataStructHash,
  verdictTypedData,
} from "@fedora/qday";
import {
  type Agreement,
  agreementSemanticIssues,
  assertValid,
  type EvidenceManifest,
  type ServiceManifest,
  type VerdictRecord,
} from "@fedora/schemas";
import { type Hex, keccak256, parseSignature, toBytes, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/**
 * TEST-ONLY keys, derived as keccak256("fedora.test-vector.<role>"). They are public by construction.
 * NEVER fund these addresses on any network.
 */
const testKey = (role: string): Hex => keccak256(toBytes(`fedora.test-vector.${role}`));
export const TEST_ACCOUNTS = {
  provider: privateKeyToAccount(testKey("provider")),
  evaluator: privateKeyToAccount(testKey("evaluator")),
  platform: privateKeyToAccount(testKey("platform")),
  owner: privateKeyToAccount(testKey("owner")),
  agent: privateKeyToAccount(testKey("agent")),
};

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.vector.${label}`));
const fixedAddress = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));

const CHAIN_ID = 44005;
const VAULT = fixedAddress("vault");
const ESCROW = fixedAddress("escrow");

const RESULTS_FILE = `${canonicalize({
  suite: "api-suite-v1",
  results: [
    { testId: "health-200", status: 200, passed: true },
    { testId: "orders-schema", status: 200, passed: true },
    { testId: "broken-500", status: 500, passed: false, expected: 200 },
  ],
})}\n`;

export function sampleDocuments() {
  const manifest: ServiceManifest = {
    type: "fedora.service-manifest",
    schemaVersion: "1.0",
    serviceId: "svc_qa_001",
    version: "1.0.0",
    providerId: "org_provider_01",
    capability: "api_validation",
    endpoint: "https://provider.example.test/jobs",
    inputSchemaRef: sha256Label("api-validation-input-v1"),
    outputSchemaRef: sha256Label("api-validation-output-v1"),
    evaluationProfile: "api-replay-v1",
    runtimeTier: "external",
    payoutAddress: TEST_ACCOUNTS.provider.address,
    priceBaseUnits: "1600000",
    maxRuntimeSeconds: 120,
    maxConcurrency: 2,
    dataClassMax: "public",
    retentionDays: 7,
    trainingOnCustomerData: false,
    modelConfigDeclared: null,
  };
  const svh = serviceVersionHash(manifest);

  const agreement: Agreement = {
    type: "fedora.agreement",
    schemaVersion: "1.0",
    termsVersion: "fedora-p0-terms-1",
    chainId: CHAIN_ID,
    token: TUSD8.address,
    vault: VAULT,
    mandateId: fixed("mandateId"),
    jobId: fixed("jobId"),
    quoteId: "quote_01JFEDORAVECTOR0000000000",
    provider: TEST_ACCOUNTS.provider.address,
    evaluator: TEST_ACCOUNTS.evaluator.address,
    platform: TEST_ACCOUNTS.platform.address,
    serviceVersionHash: svh,
    targetRef: "tgt_stg_01",
    testSuiteHash: sha256Label("api-suite-v1"),
    revision: sha256Label("staging-app@fixture-rev-1"),
    scope: { allowedActions: ["approved_test"], production: false },
    requiredArtifacts: ["results.json", "manifest.json"],
    evaluationProfile: "api-replay-v1",
    retryLimit: 1,
    price: { worker: "1600000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: 1796299820,
    deliveryDeadline: 1796300000,
    reviewDeadline: 1796300300,
    commitmentSalt: fixed("agreementSalt"),
  };
  const th = termsHash(agreement);

  const evidence: EvidenceManifest = {
    type: "fedora.evidence-manifest",
    schemaVersion: "1.0",
    jobId: agreement.jobId,
    termsHash: th,
    serviceVersionHash: svh,
    attemptId: "attempt_01",
    suiteHash: agreement.testSuiteHash,
    revision: agreement.revision,
    startedAt: "2026-12-03T12:00:00Z",
    endedAt: "2026-12-03T12:00:30Z",
    files: [
      {
        name: "results.json",
        sha256: sha256Label(RESULTS_FILE),
        bytes: new TextEncoder().encode(RESULTS_FILE).length,
        mediaType: "application/json",
      },
    ],
    summary: { executed: 3, passed: 2, failed: 1, errors: 0 },
    commitmentSalt: fixed("evidenceSalt"),
  };
  const eh = evidenceHash(evidence);

  const verdict: VerdictRecord = {
    type: "fedora.verdict",
    schemaVersion: "1.0",
    jobId: agreement.jobId,
    termsHash: th,
    evidenceHash: eh,
    profile: "api-replay-v1",
    decision: "ACCEPT",
    subjectOutcome: "DEFECT_FOUND",
    reasonCode: "DELIVERED",
    checks: [
      { check: "integrity", result: "pass" },
      { check: "scope", result: "pass" },
      { check: "completeness", result: "pass" },
      { check: "replay", result: "pass", detail: "3/3 observations matched, including broken-500" },
      { check: "drift", result: "pass" },
    ],
    evaluatedAt: "2026-12-03T12:01:00Z",
    validUntil: 1796300300,
  };

  return { manifest, agreement, evidence, verdict, resultsFile: RESULTS_FILE };
}

/** Flips s to n - s and v to the other parity: the same signer, but non-canonical (malleable). */
function malleate(signature: Hex): Hex {
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const { r, s, v } = parseSignature(signature);
  const highS = n - BigInt(s);
  return `${r}${highS.toString(16).padStart(64, "0")}${(v === 27n ? 28 : 27).toString(16)}` as Hex;
}

const big = (x: bigint) => x.toString(10);

export async function buildVectors() {
  const docs = sampleDocuments();
  for (const [name, doc] of [
    ["service-manifest", docs.manifest],
    ["agreement", docs.agreement],
    ["evidence-manifest", docs.evidence],
    ["verdict", docs.verdict],
  ] as const) {
    assertValid(name, doc);
  }
  const semantic = agreementSemanticIssues(docs.agreement);
  if (semantic.length) throw new Error(`sample agreement invalid: ${JSON.stringify(semantic)}`);

  const quote = quoteFromAgreement(docs.agreement);
  const quoteTd = quoteTypedData(CHAIN_ID, quote);
  const quoteSig = await TEST_ACCOUNTS.provider.signTypedData(quoteTd);

  const verdictMsg = {
    jobId: docs.agreement.jobId,
    evidenceHash: evidenceHash(docs.evidence),
    decision: 1,
    reasonHash: reasonHash(docs.verdict),
    validUntil: BigInt(docs.verdict.validUntil),
  };
  const verdictTd = verdictTypedData(CHAIN_ID, ESCROW, verdictMsg);
  const verdictSig = await TEST_ACCOUNTS.evaluator.signTypedData(verdictTd);

  const deliveryMsg = {
    jobId: docs.agreement.jobId,
    termsHash: termsHash(docs.agreement),
    evidenceHash: evidenceHash(docs.evidence),
  };
  const deliveryTd = deliveryTypedData(CHAIN_ID, ESCROW, deliveryMsg);
  const deliverySig = await TEST_ACCOUNTS.provider.signTypedData(deliveryTd);

  const wrongChainDigest = typedDataDigest(quoteTypedData(CHAIN_ID + 1, quote));
  const wrongVaultDigest = typedDataDigest(quoteTypedData(CHAIN_ID, { ...quote, vault: ESCROW }));

  return {
    meta: {
      description:
        "Fedora golden vectors (ADR-003). Solidity (contracts/test/unit/TypedDataVectors.t.sol) and TypeScript must both reproduce every value. Regenerate with `pnpm vectors:generate`; CI fails on drift.",
      warning: "Test-only keys derived from public strings. Never fund these addresses.",
      version: 1,
    },
    domain: {
      name: "Fedora",
      version: "1",
      chainId: CHAIN_ID,
      vault: VAULT,
      escrow: ESCROW,
      vaultDomainSeparator: domainSeparator(CHAIN_ID, VAULT),
      escrowDomainSeparator: domainSeparator(CHAIN_ID, ESCROW),
    },
    typeStrings: {
      Quote:
        "Quote(bytes32 jobId,address vault,bytes32 mandateId,address provider,address evaluator,address platform,address token,bytes32 serviceVersionHash,bytes32 termsHash,uint256 workerFee,uint256 evaluatorFee,uint256 platformFee,uint64 quoteExpiry,uint64 deliveryDeadline,uint64 reviewDeadline)",
      Verdict:
        "Verdict(bytes32 jobId,bytes32 evidenceHash,uint8 decision,bytes32 reasonHash,uint64 validUntil)",
      Delivery: "Delivery(bytes32 jobId,bytes32 termsHash,bytes32 evidenceHash)",
    },
    accounts: Object.fromEntries(Object.entries(TEST_ACCOUNTS).map(([k, a]) => [k, a.address])),
    documents: {
      serviceManifest: {
        json: docs.manifest,
        jcs: canonicalize(docs.manifest),
        serviceVersionHash: serviceVersionHash(docs.manifest),
      },
      agreement: {
        json: docs.agreement,
        jcs: canonicalize(docs.agreement),
        termsHash: termsHash(docs.agreement),
      },
      evidenceManifest: {
        json: docs.evidence,
        jcs: canonicalize(docs.evidence),
        evidenceHash: evidenceHash(docs.evidence),
      },
      verdictRecord: {
        json: docs.verdict,
        jcs: canonicalize(docs.verdict),
        reasonHash: reasonHash(docs.verdict),
      },
      resultsFile: { content: docs.resultsFile, sha256: sha256Label(docs.resultsFile) },
    },
    quote: {
      message: {
        ...quote,
        workerFee: big(quote.workerFee),
        evaluatorFee: big(quote.evaluatorFee),
        platformFee: big(quote.platformFee),
        quoteExpiry: big(quote.quoteExpiry),
        deliveryDeadline: big(quote.deliveryDeadline),
        reviewDeadline: big(quote.reviewDeadline),
      },
      structHash: typedDataStructHash(quoteTd),
      digest: typedDataDigest(quoteTd),
      signer: TEST_ACCOUNTS.provider.address,
      signature: quoteSig,
    },
    verdict: {
      message: { ...verdictMsg, validUntil: big(verdictMsg.validUntil) },
      structHash: typedDataStructHash(verdictTd),
      digest: typedDataDigest(verdictTd),
      signer: TEST_ACCOUNTS.evaluator.address,
      signature: verdictSig,
    },
    delivery: {
      message: deliveryMsg,
      structHash: typedDataStructHash(deliveryTd),
      digest: typedDataDigest(deliveryTd),
      signer: TEST_ACCOUNTS.provider.address,
      signature: deliverySig,
    },
    allowedTuple: {
      serviceHash: quote.serviceVersionHash,
      provider: quote.provider,
      evaluator: quote.evaluator,
      tupleHash: allowedTupleHash(quote.serviceVersionHash, quote.provider, quote.evaluator),
    },
    negative: {
      quoteDigestWrongChain: wrongChainDigest,
      quoteDigestWrongVault: wrongVaultDigest,
      quoteSignatureHighS: malleate(quoteSig),
      note: "Wrong-domain digests must differ from quote.digest. The high-s signature must be rejected by both TS and Solidity.",
    },
    settlement: Object.fromEntries(
      (["ACCEPTED", "REJECTED", "EXPIRED"] as const).map((path) => {
        const a = settlementAllocation(docs.agreement.price, path);
        return [
          path,
          {
            provider: big(a.provider),
            evaluator: big(a.evaluator),
            platform: big(a.platform),
            refund: big(a.refund),
          },
        ];
      }),
    ),
  };
}
