/**
 * Plugin SDK (PRD v2 §8, ADR-010 §5–6). A profile plugin is reviewed code that knows one category's
 * content: its input, acceptance, output, evidence and subject-outcome schemas, and how to verify a
 * delivery. Everything else is generic and lives here, outside the plugin:
 *
 *   1 integrity     evidence manifest valid; keccak256(JCS(manifest)) = on-chain commitment; file bytes match
 *   2 scope         jobId, termsHash, service version, profile version and input hash match the agreement
 *   3 completeness  every required artifact is present
 *   4 verify        the plugin's own checks (category content), bounded in time; a crash abstains
 *   5 record        verdict v2 built, its outcome validated against the profile's schema, decision vs checks
 *
 * A plugin never sees a key, never signs and never touches money: the host signs only after its own checks
 * (`apps/evaluator`), and only ACCEPT or REJECT reach the chain.
 */
import { canonicalize, type Hex32, sha256Label } from "@fedora/domain";
import { evidenceHash, profileVersionHash, termsHash } from "@fedora/qday";
import {
  type AgreementV2,
  type DeliveryDecision,
  type EvidenceManifestV2,
  evidenceV2SemanticIssues,
  type Payload,
  type ProfileRef,
  type ProfileVersionDocument,
  schemaRefOf,
  type VerdictCheck,
  type VerdictRecordV2,
  validate,
  verdictV2SemanticIssues,
} from "@fedora/schemas";
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import type { Hex } from "viem";

export interface ProfileSchemas {
  input: Record<string, unknown>;
  acceptance: Record<string, unknown>;
  output: Record<string, unknown>;
  /** Shape of the evidence manifest's `summary`. */
  evidence: Record<string, unknown>;
  subjectOutcome: Record<string, unknown>;
}

/**
 * Sealed evaluation inputs (ADR-011): content the buyer gave only to the evaluator, by sha256. The host
 * serves only hashes listed in the agreement's `input.sealed` and owned by the job's buyer; the plugin
 * must still check that the bytes hash to what it asked for.
 */
export interface SealedInputs {
  get(sha256: string): Promise<Uint8Array | null>;
}

/** What the plugin may read. Files are already hash-verified against the committed manifest. */
export interface VerifyContext<Env> {
  agreement: AgreementV2;
  evidence: EvidenceManifestV2;
  files: ReadonlyMap<string, Uint8Array>;
  /** Host-provided adapters (for example access to an approved target). Never keys, never money. */
  environment: Env;
  /** Chain time, Unix seconds. */
  now: number;
}

export type CheckResult = VerdictCheck;

export type VerifyOutcome =
  | { decision: "ACCEPT"; checks: CheckResult[]; subjectOutcome: Payload }
  | { decision: "REJECT" | "INCONCLUSIVE"; checks: CheckResult[]; reasonCode: string };

/** A known-answer case: a delivery whose correct verdict is fixed in advance. */
export interface GoldCase<Env> {
  id: string;
  description: string;
  expect: { decision: DeliveryDecision; reasonCode: string };
  build(): Promise<EvaluationRequest<Env>> | EvaluationRequest<Env>;
}

export interface ProfilePlugin<Env = unknown> {
  descriptor: ProfileVersionDocument;
  schemas: ProfileSchemas;
  /** Category-specific verification. Throwing makes the evaluation INCONCLUSIVE (it never guesses). */
  verify(ctx: VerifyContext<Env>): Promise<VerifyOutcome>;
  goldCases(): GoldCase<Env>[];
}

export interface EvaluationRequest<Env> {
  /** Untrusted until validated here. */
  agreement: unknown;
  /** Read from JobEscrow, never from the provider. */
  onChain: { evidenceHash: Hex; termsHash: Hex };
  /** The evidence manifest exactly as received (untrusted). */
  manifest: unknown;
  /** Files as received (untrusted), by name. */
  files: Record<string, Uint8Array>;
  environment: Env;
  now: number;
  /** Seconds a signed verdict stays valid; capped by the review deadline. */
  verdictTtlSeconds?: number;
  /** Wall-clock budget for the plugin's verify step. */
  budgetMs?: number;
}

export interface EvaluationResult {
  record: VerdictRecordV2;
  decision: DeliveryDecision;
}

/** Generic reason codes the core itself uses (PRD v2 §10). */
export const REASON = {
  DELIVERED: "DELIVERED",
  INTEGRITY_MISMATCH: "INTEGRITY_MISMATCH",
  SCOPE_MISMATCH: "SCOPE_MISMATCH",
  MISSING_REQUIRED_WORK: "MISSING_REQUIRED_WORK",
  EVALUATOR_UNAVAILABLE: "EVALUATOR_UNAVAILABLE",
  PROFILE_OUTPUT_INVALID: "PROFILE_OUTPUT_INVALID",
} as const;

export function profileRefOf(d: ProfileVersionDocument): ProfileRef {
  return { id: d.profileId, version: d.version, hash: profileVersionHash(d) };
}

export function sameProfile(a: ProfileRef, b: ProfileRef): boolean {
  return a.id === b.id && a.version === b.version && a.hash.toLowerCase() === b.hash.toLowerCase();
}

/** sha256 of the canonical input: what an evidence manifest's `inputHash` must be. */
export function inputHashOf(input: Payload) {
  return sha256Label(canonicalize(input));
}

/** goldSetHash = sha256(JCS(the cases' ids and expected verdicts)): ties qualification to a fixed set. */
export function goldSetHashOf(
  cases: readonly { id: string; expect: GoldCase<unknown>["expect"] }[],
) {
  return sha256Label(
    canonicalize(
      [...cases]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((c) => ({ id: c.id, expect: c.expect })),
    ),
  );
}

const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ??
  addFormatsModule) as (ajv: Ajv2020) => Ajv2020;

/**
 * Payload schemas are compiled once per plugin, in their own strict validator (unknown keywords and type
 * mistakes are errors; a required property need not also be declared, which JSON Schema allows).
 */
const payloadAjv = addFormats(
  new Ajv2020({ strict: true, strictRequired: false, allErrors: true, allowUnionTypes: true }),
);
const compiled = new WeakMap<object, ValidateFunction>();
export function payloadValidator(schema: Record<string, unknown>): ValidateFunction {
  let v = compiled.get(schema);
  if (!v) {
    v = payloadAjv.compile(schema);
    compiled.set(schema, v);
  }
  return v;
}

export function payloadIssues(schema: Record<string, unknown>, value: unknown): string[] {
  const v = payloadValidator(schema);
  return v(value)
    ? []
    : (v.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? "invalid"}`);
}

class Stop extends Error {
  readonly decision: "REJECT" | "INCONCLUSIVE";
  readonly reason: string;
  constructor(decision: "REJECT" | "INCONCLUSIVE", reason: string) {
    super(reason);
    this.decision = decision;
    this.reason = reason;
  }
}

const truncate = (s: string) => (s.length > 1900 ? `${s.slice(0, 1900)}…` : s);

/**
 * Evaluates one delivery under exactly the profile version the agreement names. Throws only on a host
 * error (a plugin dispatched for another profile, or an agreement that is not a valid v2 agreement):
 * those are bugs, never verdicts.
 */
export async function evaluateWithProfile<Env>(
  plugin: ProfilePlugin<Env>,
  req: EvaluationRequest<Env>,
): Promise<EvaluationResult> {
  const parsed = validate("v2/agreement", req.agreement);
  if (!parsed.ok) throw new Error(`not a v2 agreement: ${JSON.stringify(parsed.issues)}`);
  const a = parsed.value;
  const ref = profileRefOf(plugin.descriptor);
  if (!sameProfile(a.profile, ref))
    throw new Error(`profile dispatch error: agreement names ${a.profile.id}@${a.profile.version}`);

  const checks: CheckResult[] = [];
  const core = (id: string, result: CheckResult["result"], reasonCode: string, detail: string) =>
    checks.push({
      id: `core.${id}`,
      result,
      reasonCode,
      evidenceRefs: [],
      detail: truncate(detail),
    });
  const stop = (id: string, detail: string, decision: Stop["decision"], reason: string): never => {
    core(id, decision === "REJECT" ? "FAIL" : "UNKNOWN", reason, detail);
    throw new Stop(decision, reason);
  };

  let decision: DeliveryDecision = "ACCEPT";
  let reasonCode: string = REASON.DELIVERED;
  let subjectOutcome: Payload | null = null;
  let fileNames: string[] = [];

  try {
    // 1. Integrity
    const m0 = validate("v2/evidence-manifest", req.manifest);
    if (!m0.ok)
      stop(
        "integrity",
        `evidence manifest is malformed: ${m0.issues.map((i) => i.path).join(", ")}`,
        "REJECT",
        REASON.INTEGRITY_MISMATCH,
      );
    const m = (m0 as { ok: true; value: EvidenceManifestV2 }).value;
    const semantic = evidenceV2SemanticIssues(m);
    if (semantic.length > 0)
      stop(
        "integrity",
        semantic.map((i) => i.message).join("; "),
        "REJECT",
        REASON.INTEGRITY_MISMATCH,
      );
    const eh = evidenceHash(m);
    if (eh !== req.onChain.evidenceHash.toLowerCase())
      stop(
        "integrity",
        "manifest hash differs from the on-chain evidence commitment",
        "REJECT",
        REASON.INTEGRITY_MISMATCH,
      );
    const files = new Map<string, Uint8Array>();
    const tampered: string[] = [];
    for (const f of m.files) {
      const bytes = req.files[f.name];
      if (!bytes) continue; // absence is a completeness question
      if (bytes.length !== f.bytes || sha256Label(bytes) !== f.sha256) tampered.push(f.name);
      else files.set(f.name, bytes);
    }
    if (tampered.length > 0)
      stop(
        "integrity",
        `file bytes differ from the manifest: ${tampered.join(", ")}`,
        "REJECT",
        REASON.INTEGRITY_MISMATCH,
      );
    core(
      "integrity",
      "PASS",
      "OK",
      `evidenceHash ${eh} matches; ${m.files.length} file hashes verified`,
    );
    fileNames = [...files.keys()];

    // 2. Scope
    const th = termsHash(a);
    const scope: string[] = [];
    if (m.jobId !== a.jobId) scope.push("jobId");
    if (m.termsHash !== th || req.onChain.termsHash.toLowerCase() !== th) scope.push("termsHash");
    if (m.serviceVersionHash !== a.serviceVersionHash) scope.push("serviceVersionHash");
    if (!sameProfile(m.profile, a.profile)) scope.push("profile");
    if (m.inputHash !== inputHashOf(a.input)) scope.push("inputHash");
    if (scope.length > 0)
      stop(
        "scope",
        `does not match the agreement: ${scope.join(", ")}`,
        "REJECT",
        REASON.SCOPE_MISMATCH,
      );
    const summary = payloadIssues(plugin.schemas.evidence, m.summary);
    if (summary.length > 0)
      stop(
        "scope",
        `evidence summary: ${summary.join("; ")}`,
        "REJECT",
        REASON.MISSING_REQUIRED_WORK,
      );
    core(
      "scope",
      "PASS",
      "OK",
      "jobId, termsHash, service version, profile version and input match",
    );

    // 3. Completeness
    const missing = a.requiredArtifacts.filter((n) => !files.has(n));
    if (missing.length > 0)
      stop(
        "completeness",
        `required artifacts missing: ${missing.join(", ")}`,
        "REJECT",
        REASON.MISSING_REQUIRED_WORK,
      );
    core("completeness", "PASS", "OK", `${a.requiredArtifacts.length} required artifacts present`);

    // 4. The plugin's own checks, bounded; a crash or timeout abstains.
    let outcome: VerifyOutcome;
    try {
      outcome = await bounded(
        plugin.verify({
          agreement: a,
          evidence: m,
          files,
          environment: req.environment,
          now: req.now,
        }),
        req.budgetMs ?? 60_000,
      );
    } catch (e) {
      stop(
        "verify",
        `profile verifier did not finish: ${e instanceof Error ? e.message : String(e)}`,
        "INCONCLUSIVE",
        REASON.EVALUATOR_UNAVAILABLE,
      );
    }
    const o = outcome!;
    // A plugin's decision must follow from its own checks and cite only delivered files; an incoherent
    // result is the plugin's fault and abstains instead of being signed.
    const incoherent = pluginIncoherence(o, files);
    if (incoherent)
      stop(
        "verify",
        `profile result rejected: ${incoherent}`,
        "INCONCLUSIVE",
        REASON.PROFILE_OUTPUT_INVALID,
      );
    checks.push(
      ...o.checks.map((c) => (c.detail === undefined ? c : { ...c, detail: truncate(c.detail) })),
    );
    if (o.decision !== "ACCEPT") throw new Stop(o.decision, o.reasonCode);
    const bad = payloadIssues(plugin.schemas.subjectOutcome, o.subjectOutcome);
    if (bad.length > 0)
      stop(
        "outcome",
        `subject outcome invalid: ${bad.join("; ")}`,
        "INCONCLUSIVE",
        REASON.PROFILE_OUTPUT_INVALID,
      );
    subjectOutcome = o.subjectOutcome;
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    decision = e.decision;
    reasonCode = e.reason;
    subjectOutcome = null;
  }

  const ttl = req.verdictTtlSeconds ?? 300;
  const record: VerdictRecordV2 = {
    type: "fedora.verdict",
    schemaVersion: "2.0",
    jobId: a.jobId as Hex32,
    termsHash: termsHash(a) as Hex32,
    evidenceHash: req.onChain.evidenceHash.toLowerCase() as Hex32,
    profile: ref,
    deliveryDecision: decision,
    subjectOutcome,
    subjectOutcomeSchemaRef: plugin.descriptor.schemas.subjectOutcome,
    reasonCode,
    assuranceModes: plugin.descriptor.assuranceModes,
    checks,
    evaluatedAt: new Date(req.now * 1000).toISOString(),
    validUntil: Math.min(req.now + ttl, a.reviewDeadline),
  };
  const valid = validate("v2/verdict", record);
  const semantic = valid.ok ? verdictV2SemanticIssues(record, fileNames) : [];
  if (!valid.ok || semantic.length > 0)
    throw new Error(
      `evaluation produced an invalid verdict record: ${JSON.stringify(valid.ok ? semantic : valid.issues)}`,
    );
  return { record, decision };
}

function pluginIncoherence(
  o: VerifyOutcome,
  files: ReadonlyMap<string, Uint8Array>,
): string | null {
  if (o.checks.length === 0) return "no checks";
  const ids = new Set<string>();
  for (const c of o.checks) {
    if (c.id.startsWith("core.")) return `check id ${c.id} is reserved`;
    if (ids.has(c.id)) return `duplicate check ${c.id}`;
    ids.add(c.id);
    const ref = c.evidenceRefs.find((r) => !files.has(r));
    if (ref !== undefined) return `check ${c.id} cites ${ref}, which was not delivered`;
  }
  if (o.decision === "ACCEPT" && o.checks.some((c) => c.result !== "PASS"))
    return "ACCEPT with a check that did not pass";
  if (o.decision === "REJECT" && !o.checks.some((c) => c.result === "FAIL"))
    return "REJECT without a failed check";
  if (o.decision === "INCONCLUSIVE" && !o.checks.some((c) => c.result === "UNKNOWN"))
    return "INCONCLUSIVE without an undetermined check";
  if (
    o.decision !== "ACCEPT" &&
    (o.reasonCode === REASON.DELIVERED || !/^[A-Z][A-Z0-9_]{1,63}$/.test(o.reasonCode))
  )
    return `reason code ${o.reasonCode} does not fit ${o.decision}`;
  return null;
}

async function bounded<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`exceeded its ${ms} ms budget`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The static set of reviewed plugins a process may run (ADR-010 §5: no dynamic loading). Lookup is by the
 * exact profile reference; anything else is refused.
 */
export class ProfileRegistry {
  readonly #byKey = new Map<string, ProfilePlugin<never>>();

  constructor(plugins: readonly ProfilePlugin<never>[]) {
    for (const p of plugins) {
      const ref = profileRefOf(p.descriptor);
      const key = `${ref.id}@${ref.version}`;
      if (this.#byKey.has(key)) throw new Error(`duplicate profile ${key}`);
      for (const k of Object.keys(p.schemas) as (keyof ProfileSchemas)[]) {
        if (schemaRefOf(p.schemas[k]) !== p.descriptor.schemas[k])
          throw new Error(`${key}: schema ${k} does not hash to the descriptor's ref`);
      }
      this.#byKey.set(key, p);
    }
  }

  /** The plugin for exactly this reference, or null (unknown id, version or a different hash). */
  get(ref: ProfileRef): ProfilePlugin<never> | null {
    const p = this.#byKey.get(`${ref.id}@${ref.version}`);
    return p && sameProfile(profileRefOf(p.descriptor), ref) ? p : null;
  }

  descriptors(): ProfileVersionDocument[] {
    return [...this.#byKey.values()].map((p) => p.descriptor);
  }
}

export { type ReviewDecision, ReviewRuleError, reviewedVerdict } from "./review.ts";
