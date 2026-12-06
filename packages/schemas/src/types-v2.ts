/**
 * TypeScript shapes of the v2 JSON Schemas (`json/v2`, ADR-010). The schemas are the authority; these
 * types follow them. Category-specific content is `Payload`: the profile validates it, the core does not.
 */
import type { BaseUnitsString, FeeSplit, Hex32, Sha256Label } from "@fedora/domain";
import type { Address, Agreement, DataClass } from "./types.ts";

export type CategoryId = string;
export type CapabilityId = string;
export type ProfileId = string;
export type SchemaRef = Sha256Label;
export type Payload = Record<string, unknown>;

export type RiskTier = "low" | "supervised" | "restricted";
export type RuntimeTier = "external" | "managed" | "private";
export type AssuranceMode =
  | "a0-integrity"
  | "a1-deterministic"
  | "a2-source-grounded"
  | "a3-assisted-review"
  | "a4-human-review";
export type CatalogStatus =
  | "planned"
  | "implemented"
  | "tested_local"
  | "tested_aevum"
  | "active_testnet"
  | "approved_pilot"
  | "suspended";
export type DeliveryDecision = "ACCEPT" | "REJECT" | "INCONCLUSIVE";
export type MediaTypeV2 =
  | "application/json"
  | "text/plain"
  | "text/csv"
  | "text/markdown"
  | "image/png"
  | "application/pdf"
  | "application/zip";

/** Exact profile version: id, semver and keccak256(JCS(profile version document)). */
export interface ProfileRef {
  id: ProfileId;
  version: string;
  hash: Hex32;
}

export interface CategoryDefinition {
  type: "fedora.category";
  schemaVersion: "2.0";
  categoryId: CategoryId;
  displayName: string;
  description: string;
  allowedRiskTiers: RiskTier[];
  capabilities: { capabilityId: CapabilityId; description: string }[];
  defaultProfileId: ProfileId;
  namespaceOwner: string;
}

export interface ProfileVersionDocument {
  type: "fedora.profile-version";
  schemaVersion: "2.0";
  profileId: ProfileId;
  version: string;
  categoryIds: CategoryId[];
  description: string;
  assuranceModes: AssuranceMode[];
  maxRisk: RiskTier;
  supportedRuntimes: RuntimeTier[];
  schemas: {
    input: SchemaRef;
    acceptance: SchemaRef;
    output: SchemaRef;
    evidence: SchemaRef;
    subjectOutcome: SchemaRef;
  };
  requiredArtifacts: string[];
  allowedOperations: string[];
  qualification: { goldSetHash: Sha256Label; minCases: number; minRepeats: number };
  implementation: { package: string; codeHash: Sha256Label };
  /** Human review policy (ADR-012); absent means none. */
  review?: "required" | "optional";
}

export interface ServiceManifestV2 {
  type: "fedora.service-manifest";
  schemaVersion: "2.0";
  serviceId: string;
  version: string;
  providerId: string;
  agentId?: string;
  categoryId: CategoryId;
  capabilities: CapabilityId[];
  profiles: ProfileRef[];
  inputSchemaRef: SchemaRef;
  outputSchemaRef: SchemaRef;
  runtime: { tier: RuntimeTier; endpoint?: string };
  riskTier: RiskTier;
  pricing: { mode: "fixed_job"; token: Address; baseUnits: BaseUnitsString };
  limits: { maxRuntimeSeconds: number; maxConcurrency: number };
  dataPolicy: { maxClass: DataClass; retentionDays: number; trainingAllowed: boolean };
  payoutAddress: Address;
  modelConfigDeclared: string | null;
}

export interface Intent {
  type: "fedora.intent";
  schemaVersion: "2.0";
  categoryId?: CategoryId;
  requiredCapabilities: CapabilityId[];
  requiredProfileId?: ProfileId;
  requiredAssuranceModes?: AssuranceMode[];
  serviceVersionId?: string;
  input: Payload;
  acceptance?: Payload;
  dataClass: DataClass;
  maxTotalBaseUnits: BaseUnitsString;
  maxDurationSeconds: number;
  mandateId: Hex32;
  selectionPreference?: "price" | "reliability" | "latency";
  /** Human review (A4, ADR-012): the reviewer's wallet becomes the evaluator of record. */
  review?: { reviewer: Address; rubric: string };
  /** Quote under an accepted lease (Step 15). */
  leaseId?: string;
  /** An active external evaluator (Step 15). */
  evaluatorId?: string;
}

/** Human review terms of an agreement (ADR-012). The reviewer is the evaluator of record. */
export interface ReviewTerms {
  mode: "a4-human-review";
  reviewer: Address;
  rubric: string;
  onNoDecision: "expire-refund";
}

export interface AgreementV2 {
  type: "fedora.agreement";
  schemaVersion: "2.0";
  termsVersion: "fedora-v2-terms-1";
  settlementMode: "fixed-job-v1";
  chainId: number;
  token: Address;
  vault: Address;
  mandateId: Hex32;
  jobId: Hex32;
  quoteId: string;
  provider: Address;
  evaluator: Address;
  platform: Address;
  serviceVersionHash: Hex32;
  categoryId: CategoryId;
  capability: CapabilityId;
  profile: ProfileRef;
  input: Payload;
  acceptance: Payload;
  outputSchemaRef: SchemaRef;
  requiredArtifacts: string[];
  scope: { allowedOperations: string[]; production: false };
  riskTier: RiskTier;
  runtimeTier: RuntimeTier;
  retryLimit: number;
  price: FeeSplit;
  refundPolicy: "refund-less-completed-reject-evaluation";
  dataPolicy: { class: DataClass; retentionDays: number };
  quoteExpiry: number;
  deliveryDeadline: number;
  reviewDeadline: number;
  commitmentSalt: Hex32;
  review?: ReviewTerms;
}

export interface EvidenceFileV2 {
  name: string;
  sha256: Sha256Label;
  bytes: number;
  mediaType: MediaTypeV2;
}

export interface EvidenceManifestV2 {
  type: "fedora.evidence-manifest";
  schemaVersion: "2.0";
  jobId: Hex32;
  termsHash: Hex32;
  serviceVersionHash: Hex32;
  profile: ProfileRef;
  attemptId: string;
  inputHash: Sha256Label;
  outputHash?: Sha256Label;
  startedAt: string;
  endedAt: string;
  runtimeDeclared?: string | null;
  files: EvidenceFileV2[];
  summary: Payload;
  commitmentSalt: Hex32;
}

export interface VerdictCheck {
  id: string;
  result: "PASS" | "FAIL" | "UNKNOWN";
  reasonCode: string;
  evidenceRefs: string[];
  detail?: string;
}

export interface VerdictRecordV2 {
  type: "fedora.verdict";
  schemaVersion: "2.0";
  jobId: Hex32;
  termsHash: Hex32;
  evidenceHash: Hex32;
  profile: ProfileRef;
  deliveryDecision: DeliveryDecision;
  subjectOutcome: Payload | null;
  subjectOutcomeSchemaRef: SchemaRef;
  reasonCode: string;
  assuranceModes: AssuranceMode[];
  checks: VerdictCheck[];
  evaluatedAt: string;
  validUntil: number;
}

export type EventTypeV2 =
  | "category.enabled"
  | "service.version_registered"
  | "qualification.completed"
  | "qualification.revoked"
  | "quote.created"
  | "job.funding_confirmed"
  | "job.dispatched"
  | "job.acknowledged"
  | "job.artifact_ready"
  | "job.evidence_confirmed"
  | "evaluation.completed"
  | "review.required"
  | "job.finalized"
  | "job.claim_paid"
  | "job.expired"
  | "policy.denied"
  | "schedule.paused"
  | "workflow.step_completed"
  | "entitlement.expired"
  | "gateway.revoked";

export interface EventEnvelopeV2 {
  eventId: string;
  type: EventTypeV2;
  schemaVersion: "2.0";
  orgId: string;
  jobId?: Hex32;
  attemptId?: string;
  sequence: number;
  occurredAt: string;
  correlationId: string;
  payload: Record<string, unknown>;
}

/** Either agreement shape. The money path reads only the shared financial fields. */
export type AnyAgreement = Agreement | AgreementV2;
