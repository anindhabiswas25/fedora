import {
  canonicalize,
  type ErrorObject as DomainErrorObject,
  FedoraError,
  isBaseUnitsString,
  sha256Label,
  totalFees,
} from "@fedora/domain";
import { Ajv2020, type ErrorObject as AjvError, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import agreementSchema from "../json/agreement.schema.json" with { type: "json" };
import commonSchema from "../json/common.schema.json" with { type: "json" };
import errorSchema from "../json/error.schema.json" with { type: "json" };
import eventSchema from "../json/event.schema.json" with { type: "json" };
import evidenceSchema from "../json/evidence-manifest.schema.json" with { type: "json" };
import quoteRequestSchema from "../json/quote-request.schema.json" with { type: "json" };
import manifestSchema from "../json/service-manifest.schema.json" with { type: "json" };
import agreementV2Schema from "../json/v2/agreement.schema.json" with { type: "json" };
import categoryV2Schema from "../json/v2/category.schema.json" with { type: "json" };
import commonV2Schema from "../json/v2/common.schema.json" with { type: "json" };
import errorV2Schema from "../json/v2/error.schema.json" with { type: "json" };
import eventV2Schema from "../json/v2/event.schema.json" with { type: "json" };
import evidenceV2Schema from "../json/v2/evidence-manifest.schema.json" with { type: "json" };
import intentV2Schema from "../json/v2/intent.schema.json" with { type: "json" };
import profileVersionV2Schema from "../json/v2/profile-version.schema.json" with { type: "json" };
import manifestV2Schema from "../json/v2/service-manifest.schema.json" with { type: "json" };
import verdictV2Schema from "../json/v2/verdict.schema.json" with { type: "json" };
import verdictSchema from "../json/verdict.schema.json" with { type: "json" };
import type {
  Agreement,
  EventEnvelope,
  EvidenceManifest,
  QuoteRequest,
  ServiceManifest,
  VerdictRecord,
} from "./types.ts";
import type {
  AgreementV2,
  CategoryDefinition,
  EventEnvelopeV2,
  EvidenceManifestV2,
  Intent,
  ProfileVersionDocument,
  ServiceManifestV2,
  VerdictRecordV2,
} from "./types-v2.ts";

export * from "./types.ts";
export * from "./types-v2.ts";

type ErrorBody = DomainErrorObject;

interface SchemaTypes {
  "service-manifest": ServiceManifest;
  agreement: Agreement;
  "evidence-manifest": EvidenceManifest;
  verdict: VerdictRecord;
  event: EventEnvelope;
  error: ErrorBody;
  "quote-request": QuoteRequest;
  "v2/category": CategoryDefinition;
  "v2/profile-version": ProfileVersionDocument;
  "v2/service-manifest": ServiceManifestV2;
  "v2/intent": Intent;
  "v2/agreement": AgreementV2;
  "v2/evidence-manifest": EvidenceManifestV2;
  "v2/verdict": VerdictRecordV2;
  "v2/event": EventEnvelopeV2;
  "v2/error": ErrorBody;
}
export type SchemaName = keyof SchemaTypes;

const SCHEMAS: Record<SchemaName, object> = {
  "service-manifest": manifestSchema,
  agreement: agreementSchema,
  "evidence-manifest": evidenceSchema,
  verdict: verdictSchema,
  event: eventSchema,
  error: errorSchema,
  "quote-request": quoteRequestSchema,
  "v2/category": categoryV2Schema,
  "v2/profile-version": profileVersionV2Schema,
  "v2/service-manifest": manifestV2Schema,
  "v2/intent": intentV2Schema,
  "v2/agreement": agreementV2Schema,
  "v2/evidence-manifest": evidenceV2Schema,
  "v2/verdict": verdictV2Schema,
  "v2/event": eventV2Schema,
  "v2/error": errorV2Schema,
};

// ajv-formats is CommonJS; handle both default-export shapes.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv2020) => Ajv2020;

const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
addFormats(ajv);
ajv.addSchema(commonSchema);
ajv.addSchema(commonV2Schema);

const compiled = new Map<SchemaName, ValidateFunction>();
function validatorFor(name: SchemaName): ValidateFunction {
  let fn = compiled.get(name);
  if (!fn) {
    fn = ajv.compile(SCHEMAS[name]);
    compiled.set(name, fn);
  }
  return fn;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; issues: ValidationIssue[] };

function toIssues(errors: AjvError[] | null | undefined): ValidationIssue[] {
  return (errors ?? []).map((e) => ({
    path: e.instancePath || "/",
    message: e.message ?? "invalid",
  }));
}

/** Structural validation against the frozen JSON Schema. Semantic checks for agreements are separate. */
export function validate<N extends SchemaName>(
  name: N,
  data: unknown,
): ValidationResult<SchemaTypes[N]> {
  const fn = validatorFor(name);
  return fn(data)
    ? { ok: true, value: data as SchemaTypes[N] }
    : { ok: false, issues: toIssues(fn.errors) };
}

export function assertValid<N extends SchemaName>(name: N, data: unknown): SchemaTypes[N] {
  const result = validate(name, data);
  if (!result.ok) {
    throw new FedoraError("VALIDATION_FAILED", `invalid ${name}`, { issues: result.issues });
  }
  return result.value;
}

/**
 * Cross-field rules that JSON Schema cannot express (PRD §08, §09, §12, §13). The contracts enforce the
 * same rules on-chain; this check rejects bad terms before anyone signs them.
 */
export function agreementSemanticIssues(a: Agreement): ValidationIssue[] {
  return financialTermsIssues(a);
}

/** The fields every agreement version shares with the on-chain Quote. */
type FinancialTerms = Pick<
  Agreement,
  | "price"
  | "quoteExpiry"
  | "deliveryDeadline"
  | "reviewDeadline"
  | "token"
  | "vault"
  | "provider"
  | "evaluator"
  | "platform"
>;

/** Fee, deadline and role rules shared by v1 and v2 agreements; the contracts enforce the same on-chain. */
function financialTermsIssues(a: FinancialTerms): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  for (const key of ["worker", "evaluator", "platform"] as const) {
    if (!isBaseUnitsString(a.price[key])) add(`/price/${key}`, "outside uint256 range");
  }
  if (issues.length === 0) {
    try {
      totalFees(a.price);
    } catch (e) {
      add("/price", (e as Error).message);
    }
  }
  if (!(a.quoteExpiry < a.deliveryDeadline)) add("/quoteExpiry", "must be before deliveryDeadline");
  if (!(a.deliveryDeadline < a.reviewDeadline))
    add("/deliveryDeadline", "must be before reviewDeadline");
  const lower = (x: string) => x.toLowerCase();
  if (lower(a.provider) === lower(a.evaluator))
    add("/evaluator", "provider and evaluator must differ (P0)");
  if (lower(a.platform) === lower(a.evaluator))
    add("/platform", "platform and evaluator must differ (P0)");
  for (const role of ["token", "vault", "provider", "evaluator", "platform"] as const) {
    if (/^0x0{40}$/i.test(a[role])) add(`/${role}`, "zero address");
  }
  return issues;
}

export function assertValidAgreement(data: unknown): Agreement {
  const agreement = assertValid("agreement", data);
  const issues = agreementSemanticIssues(agreement);
  if (issues.length > 0)
    throw new FedoraError("VALIDATION_FAILED", "invalid agreement terms", { issues });
  return agreement;
}

/** Evidence summary must add up (PRD §17); the evaluator applies this before replay. */
export function evidenceSemanticIssues(m: EvidenceManifest): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { executed, passed, failed, errors } = m.summary;
  if (passed + failed + errors !== executed)
    issues.push({ path: "/summary", message: "passed + failed + errors must equal executed" });
  if (Date.parse(m.endedAt) < Date.parse(m.startedAt))
    issues.push({ path: "/endedAt", message: "endedAt before startedAt" });
  const names = new Set<string>();
  for (const f of m.files) {
    if (names.has(f.name)) issues.push({ path: "/files", message: `duplicate file ${f.name}` });
    names.add(f.name);
  }
  return issues;
}

// ---------------------------------------------------------------------------------------------------
// v2 (ADR-010). Structural validation uses the same `validate` with the "v2/..." names; these are the
// cross-field rules JSON Schema cannot express. Profile payloads (input, acceptance, summary,
// subjectOutcome) are validated by the profile plugin, not here.
// ---------------------------------------------------------------------------------------------------

/** Content address of a JSON Schema (or any JSON document): sha256 of its RFC 8785 canonical form. */
export function schemaRefOf(schema: unknown): `sha256:${string}` {
  return sha256Label(canonicalize(schema));
}

const RESTRICTED =
  "restricted work is denied by default through F4 (PRD v2 §13); it needs a separate approval process";

export function agreementV2SemanticIssues(a: AgreementV2): ValidationIssue[] {
  const issues = financialTermsIssues(a);
  if (a.riskTier === "restricted") issues.push({ path: "/riskTier", message: RESTRICTED });
  if (a.runtimeTier === "external" && a.dataPolicy.class !== "public") {
    issues.push({
      path: "/dataPolicy/class",
      message: "an external provider runtime may receive public data only (PRD v2 §15)",
    });
  }
  // ADR-012: under human review the reviewer is the evaluator of record, so no other key can settle.
  if (a.review && a.review.reviewer.toLowerCase() !== a.evaluator.toLowerCase())
    issues.push({
      path: "/review/reviewer",
      message: "the reviewer must be the evaluator of record",
    });
  return issues;
}

export function assertValidAgreementV2(data: unknown): AgreementV2 {
  const agreement = assertValid("v2/agreement", data);
  const issues = agreementV2SemanticIssues(agreement);
  if (issues.length > 0)
    throw new FedoraError("VALIDATION_FAILED", "invalid agreement terms", { issues });
  return agreement;
}

/** A v1 or v2 agreement, chosen by its schemaVersion; both carry the same financial terms. */
export function assertValidAnyAgreement(data: unknown): Agreement | AgreementV2 {
  const version = (data as { schemaVersion?: unknown } | null)?.schemaVersion;
  return version === "2.0" ? assertValidAgreementV2(data) : assertValidAgreement(data);
}

export function serviceManifestV2Issues(m: ServiceManifestV2): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (m.riskTier === "restricted") issues.push({ path: "/riskTier", message: RESTRICTED });
  const ids = new Set<string>();
  m.profiles.forEach((p, i) => {
    if (ids.has(p.id))
      issues.push({ path: `/profiles/${i}`, message: `profile ${p.id} listed twice` });
    ids.add(p.id);
  });
  if (!isBaseUnitsString(m.pricing.baseUnits) || m.pricing.baseUnits === "0")
    issues.push({ path: "/pricing/baseUnits", message: "must be a positive uint256" });
  if (/^0x0{40}$/i.test(m.payoutAddress))
    issues.push({ path: "/payoutAddress", message: "zero address" });
  return issues;
}

export function profileVersionIssues(p: ProfileVersionDocument): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (p.maxRisk === "restricted") issues.push({ path: "/maxRisk", message: RESTRICTED });
  if (p.qualification.minCases < 1) issues.push({ path: "/qualification", message: "no cases" });
  if ((p.review !== undefined) !== p.assuranceModes.includes("a4-human-review"))
    issues.push({
      path: "/review",
      message: "a review policy goes with a4-human-review in assuranceModes, and only with it",
    });
  return issues;
}

export function evidenceV2SemanticIssues(m: EvidenceManifestV2): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (Date.parse(m.endedAt) < Date.parse(m.startedAt))
    issues.push({ path: "/endedAt", message: "endedAt before startedAt" });
  const names = new Set<string>();
  for (const f of m.files) {
    if (names.has(f.name)) issues.push({ path: "/files", message: `duplicate file ${f.name}` });
    names.add(f.name);
  }
  return issues;
}

/**
 * The decision must agree with the checks: ACCEPT only when every check passed, REJECT only with a
 * failed check, INCONCLUSIVE only with an undetermined one. Every evidence reference must name a file.
 */
export function verdictV2SemanticIssues(
  v: VerdictRecordV2,
  evidenceFiles?: readonly string[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const results = new Set(v.checks.map((c) => c.result));
  if (v.deliveryDecision === "ACCEPT" && (results.has("FAIL") || results.has("UNKNOWN")))
    issues.push({ path: "/checks", message: "ACCEPT requires every check to pass" });
  if (v.deliveryDecision === "REJECT" && !results.has("FAIL"))
    issues.push({ path: "/checks", message: "REJECT requires a failed check" });
  if (v.deliveryDecision === "INCONCLUSIVE" && !results.has("UNKNOWN"))
    issues.push({ path: "/checks", message: "INCONCLUSIVE requires an undetermined check" });
  const ids = new Set<string>();
  v.checks.forEach((c, i) => {
    if (ids.has(c.id)) issues.push({ path: `/checks/${i}/id`, message: `duplicate check ${c.id}` });
    ids.add(c.id);
    if (evidenceFiles) {
      for (const ref of c.evidenceRefs)
        if (!evidenceFiles.includes(ref))
          issues.push({
            path: `/checks/${i}/evidenceRefs`,
            message: `${ref} is not an evidence file`,
          });
    }
  });
  return issues;
}
