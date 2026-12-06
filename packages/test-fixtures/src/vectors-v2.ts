/**
 * v2 golden vectors (ADR-010, plan Step 2). The same EIP-712 Quote, Verdict and Delivery as v1, but their
 * hashes commit to v2 documents. Solidity (`contracts/test/unit/TypedDataVectorsV2.t.sol`) and TypeScript
 * must both reproduce every value. The category `example.vector` and profile `example-vector-v1` are
 * fictional fixtures: they exist only here and are never registered or hireable.
 */
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  allowedTupleHash,
  categoryHash,
  deliveryTypedData,
  domainSeparator,
  evidenceHash,
  profileVersionHash,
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
  type AgreementV2,
  agreementV2SemanticIssues,
  assertValid,
  type CategoryDefinition,
  type EvidenceManifestV2,
  evidenceV2SemanticIssues,
  type ProfileVersionDocument,
  profileVersionIssues,
  type ServiceManifestV2,
  schemaRefOf,
  serviceManifestV2Issues,
  type VerdictRecordV2,
  verdictV2SemanticIssues,
} from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { sampleDocuments, TEST_ACCOUNTS } from "./vectors.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.vector.v2.${label}`));
const fixedAddress = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));

const CHAIN_ID = 44005;
const VAULT = fixedAddress("vault");
const ESCROW = fixedAddress("escrow");

/** Illustrative profile schemas: real profiles publish their own (Step 4). */
const SCHEMAS = {
  input: { type: "object", required: ["rows"], properties: { rows: { type: "integer" } } },
  acceptance: { type: "object", properties: { tolerance: { type: "integer" } } },
  output: { type: "object", required: ["total"], properties: { total: { type: "integer" } } },
  evidence: { type: "object", required: ["rowsIn", "rowsOut"] },
  subjectOutcome: { type: "object", required: ["result"] },
};

const OUTPUT_FILE = `${canonicalize({ total: 42 })}\n`;

export function sampleDocumentsV2() {
  const category: CategoryDefinition = {
    type: "fedora.category",
    schemaVersion: "2.0",
    categoryId: "example.vector",
    displayName: "Example (test vector only)",
    description: "A fictional category used only by the golden vectors. Never registered.",
    allowedRiskTiers: ["low"],
    capabilities: [{ capabilityId: "example.sum", description: "Sum the input rows." }],
    defaultProfileId: "example-vector-v1",
    namespaceOwner: "platform",
  };

  const profile: ProfileVersionDocument = {
    type: "fedora.profile-version",
    schemaVersion: "2.0",
    profileId: "example-vector-v1",
    version: "1.0.0",
    categoryIds: ["example.vector"],
    description: "Fictional deterministic profile for the golden vectors.",
    assuranceModes: ["a0-integrity", "a1-deterministic"],
    maxRisk: "low",
    supportedRuntimes: ["external"],
    schemas: {
      input: schemaRefOf(SCHEMAS.input),
      acceptance: schemaRefOf(SCHEMAS.acceptance),
      output: schemaRefOf(SCHEMAS.output),
      evidence: schemaRefOf(SCHEMAS.evidence),
      subjectOutcome: schemaRefOf(SCHEMAS.subjectOutcome),
    },
    requiredArtifacts: ["output.json"],
    allowedOperations: ["compute"],
    qualification: {
      goldSetHash: sha256Label("example-vector-gold-set-1"),
      minCases: 12,
      minRepeats: 3,
    },
    implementation: {
      package: "@fedora/category-example",
      codeHash: sha256Label("example-code-1"),
    },
  };
  const profileRef = {
    id: profile.profileId,
    version: profile.version,
    hash: profileVersionHash(profile),
  };

  const manifest: ServiceManifestV2 = {
    type: "fedora.service-manifest",
    schemaVersion: "2.0",
    serviceId: "svc_example_vector",
    version: "1.0.0",
    providerId: "org_provider_01",
    agentId: "agent_example",
    categoryId: "example.vector",
    capabilities: ["example.sum"],
    profiles: [profileRef],
    inputSchemaRef: profile.schemas.input,
    outputSchemaRef: profile.schemas.output,
    runtime: { tier: "external", endpoint: "https://provider.example.test/jobs" },
    riskTier: "low",
    pricing: { mode: "fixed_job", token: TUSD8.address, baseUnits: "1600000" },
    limits: { maxRuntimeSeconds: 120, maxConcurrency: 2 },
    dataPolicy: { maxClass: "public", retentionDays: 7, trainingAllowed: false },
    payoutAddress: TEST_ACCOUNTS.provider.address,
    modelConfigDeclared: null,
  };
  const svh = serviceVersionHash(manifest);

  const agreement: AgreementV2 = {
    type: "fedora.agreement",
    schemaVersion: "2.0",
    termsVersion: "fedora-v2-terms-1",
    settlementMode: "fixed-job-v1",
    chainId: CHAIN_ID,
    token: TUSD8.address,
    vault: VAULT,
    mandateId: fixed("mandateId"),
    jobId: fixed("jobId"),
    quoteId: "quote_01JFEDORAVECTORV2000000000",
    provider: TEST_ACCOUNTS.provider.address,
    evaluator: TEST_ACCOUNTS.evaluator.address,
    platform: TEST_ACCOUNTS.platform.address,
    serviceVersionHash: svh,
    categoryId: "example.vector",
    capability: "example.sum",
    profile: profileRef,
    input: { rows: 3 },
    acceptance: { tolerance: 0 },
    outputSchemaRef: profile.schemas.output,
    requiredArtifacts: ["output.json"],
    scope: { allowedOperations: ["compute"], production: false },
    riskTier: "low",
    runtimeTier: "external",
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

  const evidence: EvidenceManifestV2 = {
    type: "fedora.evidence-manifest",
    schemaVersion: "2.0",
    jobId: agreement.jobId,
    termsHash: th,
    serviceVersionHash: svh,
    profile: profileRef,
    attemptId: "attempt_01",
    inputHash: sha256Label(canonicalize(agreement.input)),
    outputHash: sha256Label(OUTPUT_FILE),
    startedAt: "2026-12-06T12:00:00Z",
    endedAt: "2026-12-06T12:00:05Z",
    runtimeDeclared: null,
    files: [
      {
        name: "output.json",
        sha256: sha256Label(OUTPUT_FILE),
        bytes: new TextEncoder().encode(OUTPUT_FILE).length,
        mediaType: "application/json",
      },
    ],
    summary: { rowsIn: 3, rowsOut: 1 },
    commitmentSalt: fixed("evidenceSalt"),
  };
  const eh = evidenceHash(evidence);

  const verdict: VerdictRecordV2 = {
    type: "fedora.verdict",
    schemaVersion: "2.0",
    jobId: agreement.jobId,
    termsHash: th,
    evidenceHash: eh,
    profile: profileRef,
    deliveryDecision: "ACCEPT",
    subjectOutcome: { result: "MATCHED" },
    subjectOutcomeSchemaRef: profile.schemas.subjectOutcome,
    reasonCode: "DELIVERED",
    assuranceModes: ["a0-integrity", "a1-deterministic"],
    checks: [
      {
        id: "integrity",
        result: "PASS",
        reasonCode: "HASHES_MATCH",
        evidenceRefs: ["output.json"],
      },
      {
        id: "recompute",
        result: "PASS",
        reasonCode: "OUTPUT_MATCHED",
        evidenceRefs: ["output.json"],
      },
    ],
    evaluatedAt: "2026-12-06T12:01:00Z",
    validUntil: 1796300300,
  };

  return {
    category,
    profile,
    manifest,
    agreement,
    evidence,
    verdict,
    outputFile: OUTPUT_FILE,
    schemas: SCHEMAS,
  };
}

const big = (x: bigint) => x.toString(10);

export async function buildVectorsV2() {
  const d = sampleDocumentsV2();
  const checks: [string, unknown][] = [
    ["v2/category", d.category],
    ["v2/profile-version", d.profile],
    ["v2/service-manifest", d.manifest],
    ["v2/agreement", d.agreement],
    ["v2/evidence-manifest", d.evidence],
    ["v2/verdict", d.verdict],
  ];
  for (const [name, doc] of checks) assertValid(name as "v2/agreement", doc);
  const semantic = [
    ...profileVersionIssues(d.profile),
    ...serviceManifestV2Issues(d.manifest),
    ...agreementV2SemanticIssues(d.agreement),
    ...evidenceV2SemanticIssues(d.evidence),
    ...verdictV2SemanticIssues(
      d.verdict,
      d.evidence.files.map((f) => f.name),
    ),
  ];
  if (semantic.length) throw new Error(`v2 sample documents invalid: ${JSON.stringify(semantic)}`);

  const quote = quoteFromAgreement(d.agreement);
  const quoteTd = quoteTypedData(CHAIN_ID, quote);
  const quoteSig = await TEST_ACCOUNTS.provider.signTypedData(quoteTd);

  const verdictMsg = {
    jobId: d.agreement.jobId,
    evidenceHash: evidenceHash(d.evidence),
    decision: 1,
    reasonHash: reasonHash(d.verdict),
    validUntil: BigInt(d.verdict.validUntil),
  };
  const verdictTd = verdictTypedData(CHAIN_ID, ESCROW, verdictMsg);
  const verdictSig = await TEST_ACCOUNTS.evaluator.signTypedData(verdictTd);

  const deliveryMsg = {
    jobId: d.agreement.jobId,
    termsHash: termsHash(d.agreement),
    evidenceHash: evidenceHash(d.evidence),
  };
  const deliveryTd = deliveryTypedData(CHAIN_ID, ESCROW, deliveryMsg);
  const deliverySig = await TEST_ACCOUNTS.provider.signTypedData(deliveryTd);

  // A v1 agreement with the same parties, fees and deadlines: its termsHash must differ (ADR-010 §2).
  const v1 = sampleDocuments().agreement;
  const v1Twin = {
    ...v1,
    chainId: d.agreement.chainId,
    vault: d.agreement.vault,
    mandateId: d.agreement.mandateId,
    jobId: d.agreement.jobId,
    serviceVersionHash: d.agreement.serviceVersionHash,
    commitmentSalt: d.agreement.commitmentSalt,
  };

  return {
    meta: {
      description:
        "Fedora v2 golden vectors (ADR-010). The v1 EIP-712 types commit to v2 documents. Solidity (contracts/test/unit/TypedDataVectorsV2.t.sol) and TypeScript must both reproduce every value. example.vector is fictional.",
      warning: "Test-only keys derived from public strings. Never fund these addresses.",
      version: 1,
    },
    domain: {
      chainId: CHAIN_ID,
      vault: VAULT,
      escrow: ESCROW,
      vaultDomainSeparator: domainSeparator(CHAIN_ID, VAULT),
      escrowDomainSeparator: domainSeparator(CHAIN_ID, ESCROW),
    },
    documents: {
      category: {
        json: d.category,
        jcs: canonicalize(d.category),
        categoryHash: categoryHash(d.category),
      },
      profileVersion: {
        json: d.profile,
        jcs: canonicalize(d.profile),
        profileVersionHash: profileVersionHash(d.profile),
      },
      serviceManifest: {
        json: d.manifest,
        jcs: canonicalize(d.manifest),
        serviceVersionHash: serviceVersionHash(d.manifest),
      },
      agreement: {
        json: d.agreement,
        jcs: canonicalize(d.agreement),
        termsHash: termsHash(d.agreement),
      },
      evidenceManifest: {
        json: d.evidence,
        jcs: canonicalize(d.evidence),
        evidenceHash: evidenceHash(d.evidence),
      },
      verdictRecord: {
        json: d.verdict,
        jcs: canonicalize(d.verdict),
        reasonHash: reasonHash(d.verdict),
      },
      outputFile: { content: d.outputFile, sha256: sha256Label(d.outputFile) },
      profileSchemas: Object.fromEntries(
        Object.entries(d.schemas).map(([k, v]) => [k, { json: v, ref: schemaRefOf(v) }]),
      ),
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
    separation: {
      note: "A v1 agreement with the same financial terms commits to a different termsHash.",
      v1TwinTermsHash: termsHash(v1Twin),
      v2TermsHash: termsHash(d.agreement),
    },
  };
}
