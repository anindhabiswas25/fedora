import {
  type ErrorObject as DomainErrorObject,
  FedoraError,
  isBaseUnitsString,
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
import verdictSchema from "../json/verdict.schema.json" with { type: "json" };
import type {
  Agreement,
  EventEnvelope,
  EvidenceManifest,
  QuoteRequest,
  ServiceManifest,
  VerdictRecord,
} from "./types.ts";

export * from "./types.ts";

type ErrorBody = DomainErrorObject;

interface SchemaTypes {
  "service-manifest": ServiceManifest;
  agreement: Agreement;
  "evidence-manifest": EvidenceManifest;
  verdict: VerdictRecord;
  event: EventEnvelope;
  error: ErrorBody;
  "quote-request": QuoteRequest;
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
};

// ajv-formats is CommonJS; handle both default-export shapes.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv2020) => Ajv2020;

const ajv = new Ajv2020({ strict: true, allErrors: true, allowUnionTypes: true });
addFormats(ajv);
ajv.addSchema(commonSchema);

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
