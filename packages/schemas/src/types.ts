import type { BaseUnitsString, FeeSplit, Hex32, Sha256Label } from "@fedora/domain";

export type Address = `0x${string}`;
export type DataClass = "public" | "internal" | "confidential" | "restricted";
export type EvaluationProfile = "api-replay-v1" | "browser-replay-v1";
export type Capability = "api_validation" | "browser_validation";

export interface ServiceManifest {
  type: "fedora.service-manifest";
  schemaVersion: "1.0";
  serviceId: string;
  version: string;
  providerId: string;
  capability: Capability;
  endpoint: string;
  inputSchemaRef: Sha256Label;
  outputSchemaRef: Sha256Label;
  evaluationProfile: EvaluationProfile;
  runtimeTier: "external" | "managed" | "customer_hosted";
  payoutAddress: Address;
  priceBaseUnits: BaseUnitsString;
  maxRuntimeSeconds: number;
  maxConcurrency: number;
  dataClassMax: DataClass;
  retentionDays: number;
  trainingOnCustomerData: boolean;
  modelConfigDeclared: string | null;
}

export interface Agreement {
  type: "fedora.agreement";
  schemaVersion: "1.0";
  termsVersion: "fedora-p0-terms-1";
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
  targetRef: string;
  testSuiteHash: Sha256Label;
  revision: Sha256Label;
  scope: { allowedActions: "approved_test"[]; production: false };
  requiredArtifacts: string[];
  evaluationProfile: EvaluationProfile;
  retryLimit: number;
  price: FeeSplit;
  refundPolicy: "refund-less-completed-reject-evaluation";
  dataPolicy: { class: DataClass; retentionDays: number };
  quoteExpiry: number;
  deliveryDeadline: number;
  reviewDeadline: number;
  commitmentSalt: Hex32;
}

export interface EvidenceFile {
  name: string;
  sha256: Sha256Label;
  bytes: number;
  mediaType: "application/json" | "text/plain" | "image/png" | "application/zip";
}

export interface EvidenceManifest {
  type: "fedora.evidence-manifest";
  schemaVersion: "1.0";
  jobId: Hex32;
  termsHash: Hex32;
  serviceVersionHash: Hex32;
  attemptId: string;
  suiteHash: Sha256Label;
  revision: Sha256Label;
  startedAt: string;
  endedAt: string;
  files: EvidenceFile[];
  summary: { executed: number; passed: number; failed: number; errors: number };
  commitmentSalt: Hex32;
}

export type VerdictReasonCode =
  | "DELIVERED"
  | "INTEGRITY_MISMATCH"
  | "SCOPE_MISMATCH"
  | "MISSING_REQUIRED_WORK"
  | "REPLAY_MISMATCH"
  | "ENVIRONMENT_DRIFT"
  | "EVALUATOR_UNAVAILABLE"
  | "AMBIGUOUS_SCOPE";

export interface VerdictRecord {
  type: "fedora.verdict";
  schemaVersion: "1.0";
  jobId: Hex32;
  termsHash: Hex32;
  evidenceHash: Hex32;
  profile: EvaluationProfile;
  decision: "ACCEPT" | "REJECT" | "INCONCLUSIVE";
  subjectOutcome: "NO_DEFECT_FOUND" | "DEFECT_FOUND" | "NOT_ASSESSED";
  reasonCode: VerdictReasonCode;
  checks: {
    check: "integrity" | "scope" | "completeness" | "replay" | "drift";
    result: "pass" | "fail" | "inconclusive";
    detail?: string;
  }[];
  evaluatedAt: string;
  validUntil: number;
}

export type EventType =
  | "job.funding_confirmed"
  | "job.dispatched"
  | "job.acknowledged"
  | "job.artifact_ready"
  | "job.evidence_confirmed"
  | "job.evaluation_recorded"
  | "job.finalized"
  | "job.claim_paid"
  | "job.expired"
  | "qualification.updated"
  | "policy.denied";

export interface EventEnvelope {
  eventId: string;
  type: EventType;
  schemaVersion: "1.0";
  jobId?: Hex32;
  attemptId?: string;
  sequence: number;
  occurredAt: string;
  correlationId: string;
  payload: Record<string, unknown>;
}

export interface QuoteRequest {
  serviceVersionId: string;
  targetRef: string;
  suiteId: string;
  mandateId: Hex32;
  maxTotalBaseUnits: BaseUnitsString;
  requiredEvaluation: EvaluationProfile;
}
