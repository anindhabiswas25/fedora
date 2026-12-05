import { createHash } from "node:crypto";
import type {
  BuyerClient,
  FedoraApiError,
  JobStatus,
  Quote,
  Receipt,
  ServiceEntry,
  Target,
} from "@fedora/buyer-sdk";
import { formatTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import { fedoraVaultAbi, type QuoteMessage, quoteFromAgreement, termsHash } from "@fedora/qday";
import type { Agreement } from "@fedora/schemas";
import { Ajv2020 } from "ajv/dist/2020.js";
import { type Address, decodeFunctionData, type Hex } from "viem";
import type { FundingSigner } from "./signer.ts";

/**
 * Tool gateway (PRD §15). The only way the agent touches Fedora. It exposes exactly the eight buyer tools;
 * there is no transfer, shell, policy, self-approval or verdict tool. Every call is schema-checked,
 * budgeted, scoped by the agent's policy and logged. Policy is enforced HERE and in the API and contracts,
 * never by trusting the planner.
 */
export const TOOL_NAMES = [
  "discover_services",
  "get_quote",
  "validate_agreement",
  "request_funding",
  "get_job",
  "get_evidence",
  "get_receipt",
  "request_human_review",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface AgentPolicy {
  chainId: number;
  vault: Address;
  /** The on-chain mandate this agent funds under. */
  mandateId: Hex;
  /** Local ceiling per job in base units; keep it at or below the mandate's per-job cap. */
  maxPerJobBaseUnits: bigint;
  /** Jobs up to this total may be funded without a human; 0n means a human approves every job. */
  autoFundMaxBaseUnits: bigint;
  /** If set, quotes must name exactly this evaluator / platform. */
  evaluator?: Address;
  platform?: Address;
}

export interface AgentLimits {
  /** Wall-clock budget for one run. */
  maxWallMs: number;
  /** Total tool calls per run. */
  maxToolCalls: number;
  /** Per-tool call budgets. `request_funding` is 1: a run can never fund twice. */
  perTool: Record<ToolName, number>;
  /** Invalid planner outputs tolerated before the run is blocked. */
  maxPlannerAttempts: number;
  /** Status polling interval while waiting for a job. */
  pollIntervalMs: number;
}

export const DEFAULT_LIMITS: AgentLimits = {
  maxWallMs: 20 * 60_000,
  maxToolCalls: 1_000,
  perTool: {
    discover_services: 3,
    get_quote: 3,
    validate_agreement: 5,
    request_funding: 1,
    get_job: 900,
    get_evidence: 3,
    get_receipt: 20,
    request_human_review: 3,
  },
  maxPlannerAttempts: 2,
  pollIntervalMs: 1_000,
};

export type GatewayErrorCode =
  | "TOOL_NOT_ALLOWED"
  | "INVALID_ARGUMENTS"
  | "LIMIT_EXCEEDED"
  | "TARGET_NOT_APPROVED"
  | "SUITE_NOT_ALLOWED"
  | "BUDGET_EXCEEDED"
  | "MANDATE_MISMATCH"
  | "UNKNOWN_SERVICE"
  | "AGREEMENT_NOT_VALIDATED"
  | "APPROVAL_REQUIRED"
  | "SIGNER_REFUSED"
  | "PREPARED_TX_MISMATCH"
  | "ALREADY_FUNDED"
  | "EVIDENCE_MISMATCH"
  | "API_ERROR";

export type ToolResult<T = unknown> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: {
        code: GatewayErrorCode;
        message: string;
        retryable: boolean;
        reasons?: string[];
        apiCode?: string;
        requestId?: string | null;
      };
    };

export interface ToolCallLog {
  seq: number;
  tool: string;
  args: unknown;
  ok: boolean;
  code?: string;
  reasons?: string[];
  ms: number;
  at: string;
}

export interface AgreementCheck {
  quoteId: string;
  valid: boolean;
  problems: string[];
  totalBaseUnits: string;
  needsHumanApproval: boolean;
}

export interface HumanReviewRequest {
  requestId: string;
  subject: { quoteId?: string; jobId?: Hex };
  reason: string;
  summary: Record<string, unknown>;
  status: "PENDING_HUMAN";
}

/** Evidence as the agent reports it: hashes verified against the receipt, provider strings kept as data. */
export interface VerifiedEvidence {
  files: { name: string; sha256: string; bytes: number; verified: boolean }[];
  results: {
    file: "results.json";
    sha256: string;
    suiteId: string;
    observations: {
      testId: string;
      path: string;
      outcome: "PASS" | "FAIL" | "ERROR";
      status: number | null;
      schemaValid: boolean | null;
    }[];
  } | null;
}

const ajv = new Ajv2020({ strict: true, allErrors: true });
const id = (prefix: string) => ({ type: "string", pattern: `^${prefix}_[0-9A-Z]{26}$` });
const jobId = { type: "string", pattern: "^0x[0-9a-fA-F]{64}$" };
const obj = (required: string[], properties: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  required,
  properties,
});
const ARG_SCHEMAS: Record<ToolName, object> = {
  discover_services: obj(["capability", "profile"], {
    capability: { enum: ["api_validation"] },
    profile: { enum: ["api-replay-v1"] },
    dataClass: { enum: ["public", "internal", "confidential", "restricted"] },
  }),
  get_quote: obj(["serviceVersionId", "targetId", "suiteId", "maxTotalBaseUnits"], {
    serviceVersionId: id("sv"),
    targetId: id("tgt"),
    suiteId: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,63}$" },
    maxTotalBaseUnits: { type: "string", pattern: "^(0|[1-9][0-9]{0,30})$" },
  }),
  validate_agreement: obj(["quoteId"], { quoteId: id("quote") }),
  request_funding: obj(["quoteId"], {
    quoteId: id("quote"),
    mandateId: { type: "string", pattern: "^0x[0-9a-fA-F]{64}$" },
  }),
  get_job: obj(["jobId"], { jobId }),
  get_evidence: obj(["jobId"], { jobId }),
  get_receipt: obj(["jobId"], { jobId }),
  request_human_review: obj(["reason"], {
    reason: { type: "string", minLength: 1, maxLength: 500 },
    quoteId: id("quote"),
    jobId,
  }),
};
const validators = Object.fromEntries(
  Object.entries(ARG_SCHEMAS).map(([k, s]) => [k, ajv.compile(s)]),
) as Record<ToolName, ReturnType<typeof ajv.compile>>;

const lower = (a: string) => a.toLowerCase();
const sha256 = (b: Uint8Array) => `sha256:${createHash("sha256").update(b).digest("hex")}`;

export interface GatewayOptions {
  client: BuyerClient;
  signer: FundingSigner;
  policy: AgentPolicy;
  limits?: Partial<AgentLimits>;
  now?: () => number;
}

export function createGateway(o: GatewayOptions) {
  const limits: AgentLimits = {
    ...DEFAULT_LIMITS,
    ...o.limits,
    perTool: { ...DEFAULT_LIMITS.perTool, ...o.limits?.perTool },
  };
  const now = o.now ?? (() => Date.now());
  const deadline = now() + limits.maxWallMs;
  const log: ToolCallLog[] = [];
  const used = new Map<string, number>();
  let total = 0;

  // Run state: what discovery said, which targets are approved, which quotes passed validation and
  // which a human approved. None of it can be written by the planner.
  const services = new Map<string, ServiceEntry>();
  const targets = new Map<string, Target>();
  const validated = new Map<string, AgreementCheck>();
  /** The exact on-chain quote each validated agreement must fund: derived locally from the hashed terms. */
  const expectedQuotes = new Map<string, QuoteMessage>();
  const approvals = new Map<string, string>();
  const reviews: HumanReviewRequest[] = [];
  let fundedJob: Hex | null = null;

  const fail = (
    code: GatewayErrorCode,
    message: string,
    extra: Partial<Extract<ToolResult, { ok: false }>["error"]> = {},
  ): ToolResult<never> => ({
    ok: false,
    error: { code, message, retryable: false, ...extra },
  });

  const apiFail = (e: unknown): ToolResult<never> => {
    const err = e as FedoraApiError;
    if (err?.name !== "FedoraApiError") throw e;
    return {
      ok: false,
      error: {
        code:
          err.code === "BUDGET_EXCEEDED"
            ? "BUDGET_EXCEEDED"
            : err.code === "TARGET_NOT_APPROVED"
              ? "TARGET_NOT_APPROVED"
              : "API_ERROR",
        message: err.message,
        retryable: err.retryable,
        apiCode: err.code,
        requestId: err.requestId,
        ...(err.reasons.length ? { reasons: err.reasons } : {}),
      },
    };
  };

  async function approvedTargets(): Promise<Map<string, Target>> {
    if (targets.size === 0) {
      let cursor: string | undefined;
      do {
        const page = await o.client.listTargets({ limit: 100, ...(cursor ? { cursor } : {}) });
        for (const t of page.data) targets.set(t.id, t);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
    }
    return targets;
  }

  const handlers: Record<ToolName, (a: never) => Promise<ToolResult>> = {
    async discover_services(a: { capability: string; profile: string; dataClass?: string }) {
      try {
        const r = await o.client.discoverServices({ ...a, limit: 20 });
        for (const s of r.data) services.set(s.serviceVersionId, s);
        if (r.data.length === 0)
          return fail("UNKNOWN_SERVICE", "no eligible service for this task");
        return { ok: true, data: { services: r.data, ranking: r.ranking } };
      } catch (e) {
        return apiFail(e);
      }
    },

    async get_quote(a: {
      serviceVersionId: string;
      targetId: string;
      suiteId: string;
      maxTotalBaseUnits: string;
    }) {
      const budget = BigInt(a.maxTotalBaseUnits);
      if (budget > o.policy.maxPerJobBaseUnits) {
        return fail("BUDGET_EXCEEDED", "requested budget is above the agent's per-job limit", {
          reasons: ["AGENT_PER_JOB_LIMIT"],
        });
      }
      if (!services.has(a.serviceVersionId)) {
        return fail(
          "UNKNOWN_SERVICE",
          "quote only services returned by discover_services in this run",
        );
      }
      const target = (await approvedTargets()).get(a.targetId);
      if (!target || target.revoked)
        return fail("TARGET_NOT_APPROVED", "target is not an approved target of this tenant");
      const suite = target.suites.find(
        (s) => s.suiteId === a.suiteId && s.profile === "api-replay-v1",
      );
      if (!suite)
        return fail("SUITE_NOT_ALLOWED", "suite is not permitted on this target for api-replay-v1");
      try {
        const q = await o.client.requestQuote({
          serviceVersionId: a.serviceVersionId,
          targetRef: a.targetId,
          suiteId: a.suiteId,
          mandateId: o.policy.mandateId,
          maxTotalBaseUnits: a.maxTotalBaseUnits,
          requiredEvaluation: "api-replay-v1",
        });
        const signed =
          q.status === "SIGNED"
            ? q
            : await o.client.waitForSignedQuote(q.quoteId, { timeoutMs: 60_000 });
        return { ok: true, data: quoteSummary(signed) };
      } catch (e) {
        return apiFail(e);
      }
    },

    async validate_agreement(a: { quoteId: string }) {
      let q: Quote;
      try {
        q = await o.client.getQuote(a.quoteId);
      } catch (e) {
        return apiFail(e);
      }
      const problems: string[] = [];
      const ag = q.agreement as unknown as Agreement;
      const svc = services.get(q.serviceVersionId);
      // Every check reads the agreement (the hashed, signed terms), never the envelope around it.
      const target = (await approvedTargets()).get(ag.targetRef);
      const suite = target?.suites.find((s) => s.suiteHash === ag.testSuiteHash);
      const t = BigInt(ag.price.worker) + BigInt(ag.price.evaluator) + BigInt(ag.price.platform);

      if (q.status !== "SIGNED") problems.push(`quote is ${q.status}`);
      if (!svc) problems.push("service version was not returned by discovery in this run");
      if (svc && lower(ag.provider) !== lower(svc.payoutAddress))
        problems.push("provider recipient differs from the registered payout address");
      if (lower(q.recipients.provider) !== lower(ag.provider))
        problems.push("quoted provider recipient differs from the agreement");
      if (!target || target.revoked) problems.push("target is not approved");
      if (!suite) problems.push("suite hash is not one of the target's permitted suites");
      if (suite && suite.profile !== "api-replay-v1")
        problems.push("the permitted suite is not an api-replay-v1 suite");
      if (ag.targetRef !== q.targetRef) problems.push("quoted target differs from the agreement");
      if (lower(ag.jobId) !== lower(q.jobId))
        problems.push("quoted jobId differs from the agreement");
      if (lower(ag.token) !== lower(q.token))
        problems.push("quoted token differs from the agreement");
      if (target && ag.revision !== target.revision)
        problems.push("target revision differs from the approved revision");
      if (ag.evaluationProfile !== "api-replay-v1")
        problems.push("evaluation profile is not api-replay-v1");
      if (ag.chainId !== o.policy.chainId) problems.push("chain differs from the agent's chain");
      if (lower(ag.vault) !== lower(o.policy.vault))
        problems.push("vault differs from the agent's vault");
      if (lower(ag.mandateId) !== lower(o.policy.mandateId))
        problems.push("mandate differs from the agent's mandate");
      if (o.policy.evaluator && lower(ag.evaluator) !== lower(o.policy.evaluator))
        problems.push("evaluator differs from the expected evaluator");
      if (o.policy.platform && lower(ag.platform) !== lower(o.policy.platform))
        problems.push("platform recipient differs from the expected platform");
      if (t > o.policy.maxPerJobBaseUnits)
        problems.push("total is above the agent's per-job limit");
      if (BigInt(q.totals.total) !== t) problems.push("quoted totals do not add up");
      if (termsHash(ag).toLowerCase() !== q.termsHash.toLowerCase())
        problems.push("termsHash does not match the agreement");
      if (ag.scope.production !== false) problems.push("agreement allows a production target");
      if (q.quoteExpiry * 1000 <= now()) problems.push("quote expired");

      const check: AgreementCheck = {
        quoteId: q.quoteId,
        valid: problems.length === 0,
        problems,
        totalBaseUnits: t.toString(),
        needsHumanApproval: t > o.policy.autoFundMaxBaseUnits,
      };
      validated.set(q.quoteId, check);
      if (check.valid) expectedQuotes.set(q.quoteId, quoteFromAgreement(ag));
      else expectedQuotes.delete(q.quoteId);
      return { ok: true, data: check };
    },

    async request_funding(a: { quoteId: string; mandateId?: Hex }) {
      if (fundedJob)
        return fail("ALREADY_FUNDED", "this run already funded a job; a run funds at most one");
      if (a.mandateId && lower(a.mandateId) !== lower(o.policy.mandateId)) {
        return fail("MANDATE_MISMATCH", "this agent funds only under its configured mandate");
      }
      const check = validated.get(a.quoteId);
      if (!check?.valid) {
        return fail(
          "AGREEMENT_NOT_VALIDATED",
          "validate_agreement must pass for this quote first",
          {
            reasons: check?.problems ?? [],
          },
        );
      }
      if (check.needsHumanApproval && !approvals.has(a.quoteId)) {
        return fail("APPROVAL_REQUIRED", "a human must approve this job before funding");
      }
      try {
        const prep = await o.client.prepareJob(a.quoteId, o.policy.mandateId);
        // The API prepared this call: fund only if it carries exactly the quote validated above.
        const expected = expectedQuotes.get(a.quoteId) as QuoteMessage;
        const mismatch = preparedMismatch(prep, expected, o.policy);
        if (mismatch.length > 0) {
          return fail(
            "PREPARED_TX_MISMATCH",
            "the prepared transaction is not the validated agreement",
            {
              reasons: mismatch,
            },
          );
        }
        const sent = await o.signer.fund({
          ...prep.transaction,
          expect: { jobId: expected.jobId, termsHash: expected.termsHash },
        });
        if (!sent.ok) {
          return fail("SIGNER_REFUSED", "the scoped signer refused the transaction", {
            reasons: sent.reasons,
          });
        }
        fundedJob = prep.jobId;
        const r = await o.client.reportFunding(prep.jobId, sent.txHash);
        return {
          ok: true,
          data: {
            jobId: prep.jobId,
            txHash: sent.txHash,
            status: r.status,
            approvedBy: approvals.get(a.quoteId) ?? "policy (auto-fund limit)",
          },
        };
      } catch (e) {
        return apiFail(e);
      }
    },

    async get_job(a: { jobId: Hex }) {
      try {
        return { ok: true, data: await o.client.getJob(a.jobId) };
      } catch (e) {
        return apiFail(e);
      }
    },

    async get_evidence(a: { jobId: Hex }) {
      try {
        const receipt = await o.client.getReceipt(a.jobId);
        const out: VerifiedEvidence = { files: [], results: null };
        for (const f of receipt.evidence.files) {
          out.files.push({ name: f.name, sha256: f.sha256, bytes: f.bytes, verified: false });
        }
        const rf = receipt.evidence.files.find((f) => f.name === "results.json" && f.available);
        if (rf) {
          const bytes = await o.client.downloadArtifact(a.jobId, "results.json");
          const got = sha256(bytes);
          if (got !== rf.sha256)
            return fail("EVIDENCE_MISMATCH", "results.json does not match the committed hash");
          const entry = out.files.find((f) => f.name === "results.json");
          if (entry) entry.verified = true;
          try {
            out.results = { file: "results.json", sha256: got, ...readResults(bytes) };
          } catch {
            return fail(
              "EVIDENCE_MISMATCH",
              "results.json is not a readable api-replay-v1 results document",
            );
          }
        }
        return { ok: true, data: out };
      } catch (e) {
        return apiFail(e);
      }
    },

    async get_receipt(a: { jobId: Hex }) {
      try {
        return { ok: true, data: await o.client.getReceipt(a.jobId) };
      } catch (e) {
        return apiFail(e);
      }
    },

    async request_human_review(a: { reason: string; quoteId?: string; jobId?: Hex }) {
      const check = a.quoteId ? validated.get(a.quoteId) : undefined;
      const r: HumanReviewRequest = {
        requestId: `review_${reviews.length + 1}`,
        subject: {
          ...(a.quoteId ? { quoteId: a.quoteId } : {}),
          ...(a.jobId ? { jobId: a.jobId } : {}),
        },
        reason: a.reason,
        summary: check
          ? {
              total: `${formatTokenAmount(BigInt(check.totalBaseUnits), TUSD8_DECIMALS)} tUSD8`,
              agreementValid: check.valid,
              problems: check.problems,
            }
          : {},
        status: "PENDING_HUMAN",
      };
      reviews.push(r);
      return { ok: true, data: r };
    },
  };

  /** The single entry point for tool use, by the runner or by a model. */
  async function invoke(tool: string, args: unknown): Promise<ToolResult> {
    const started = now();
    const record = (r: ToolResult) => {
      log.push({
        seq: log.length + 1,
        tool,
        args,
        ok: r.ok,
        ...(r.ok
          ? {}
          : { code: r.error.code, ...(r.error.reasons ? { reasons: r.error.reasons } : {}) }),
        ms: now() - started,
        at: new Date(started).toISOString(),
      });
      return r;
    };
    if (!(TOOL_NAMES as readonly string[]).includes(tool)) {
      return record(fail("TOOL_NOT_ALLOWED", `no such tool: ${tool.slice(0, 64)}`));
    }
    const name = tool as ToolName;
    if (started >= deadline)
      return record(
        fail("LIMIT_EXCEEDED", "run time budget exhausted", { reasons: ["WALL_TIME"] }),
      );
    if (total >= limits.maxToolCalls)
      return record(
        fail("LIMIT_EXCEEDED", "tool call budget exhausted", { reasons: ["TOOL_CALLS"] }),
      );
    if ((used.get(name) ?? 0) >= limits.perTool[name]) {
      return record(
        fail("LIMIT_EXCEEDED", `${name} budget exhausted`, { reasons: [`PER_TOOL:${name}`] }),
      );
    }
    total++;
    used.set(name, (used.get(name) ?? 0) + 1);
    const v = validators[name];
    if (!v(args)) {
      return record(
        fail("INVALID_ARGUMENTS", "arguments do not match the tool schema", {
          reasons: (v.errors ?? []).map((e) =>
            e.keyword === "additionalProperties"
              ? `unknown field "${String(e.params.additionalProperty)}"`
              : `${e.instancePath || "(root)"} ${e.message}`,
          ),
        }),
      );
    }
    return record(await handlers[name](args as never));
  }

  return {
    invoke,
    /** A human (not the planner, not a tool) approves a validated quote. */
    approve(quoteId: string, approvedBy: string) {
      if (!validated.get(quoteId)?.valid)
        throw new Error("only a validated agreement can be approved");
      approvals.set(quoteId, approvedBy);
    },
    approvedTargets,
    limits,
    log,
    reviews,
    deadlineReached: () => now() >= deadline,
  };
}

export type Gateway = ReturnType<typeof createGateway>;

function quoteSummary(q: Quote) {
  return {
    quoteId: q.quoteId,
    status: q.status,
    jobId: q.jobId,
    serviceVersionId: q.serviceVersionId,
    targetRef: q.targetRef,
    totals: q.totals,
    recipients: q.recipients,
    deliveryDeadline: q.deliveryDeadline,
    reviewDeadline: q.reviewDeadline,
    quoteExpiry: q.quoteExpiry,
    assuranceLimitations: q.assuranceLimitations,
  };
}

/** Parses results.json strictly into the fields the report uses; anything else in it is ignored. */
function readResults(
  bytes: Uint8Array,
): Omit<NonNullable<VerifiedEvidence["results"]>, "file" | "sha256"> {
  const doc = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
    type?: unknown;
    suiteId?: unknown;
    observations?: unknown;
  };
  if (doc.type !== "fedora.api-replay-results" || !Array.isArray(doc.observations)) {
    throw new Error("results.json is not an api-replay-v1 results document");
  }
  const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
  return {
    suiteId: str(doc.suiteId, 64),
    observations: doc.observations.slice(0, 500).map((raw) => {
      const o = raw as Record<string, unknown>;
      const outcome = o.outcome === "PASS" || o.outcome === "FAIL" ? o.outcome : "ERROR";
      return {
        testId: str(o.testId, 64),
        path: str(o.path),
        outcome,
        status: typeof o.status === "number" ? o.status : null,
        schemaValid: typeof o.schemaValid === "boolean" ? o.schemaValid : null,
      };
    }),
  };
}

export type { JobStatus, Receipt };

const QUOTE_FIELDS = [
  "jobId",
  "vault",
  "mandateId",
  "provider",
  "evaluator",
  "platform",
  "token",
  "serviceVersionHash",
  "termsHash",
  "workerFee",
  "evaluatorFee",
  "platformFee",
  "quoteExpiry",
  "deliveryDeadline",
  "reviewDeadline",
] as const satisfies readonly (keyof QuoteMessage)[];

/**
 * Compares a prepared funding call with the quote derived from the validated agreement, field by field.
 * Returns the names of what differs (empty when the call funds exactly the validated terms).
 */
export function preparedMismatch(
  prep: { jobId: Hex; transaction: { chainId: number; to: Address; data: Hex; value: string } },
  expected: QuoteMessage,
  policy: { chainId: number; vault: Address },
): string[] {
  const out: string[] = [];
  const tx = prep.transaction;
  if (tx.chainId !== policy.chainId) out.push("chainId");
  if (lower(tx.to) !== lower(policy.vault)) out.push("to");
  if (tx.value !== "0") out.push("value");
  if (lower(prep.jobId) !== lower(expected.jobId)) out.push("prepared.jobId");
  let quote: QuoteMessage;
  try {
    const d = decodeFunctionData({ abi: fedoraVaultAbi, data: tx.data });
    if (d.functionName !== "fundJob") return [...out, "function"];
    quote = (d.args as unknown as [QuoteMessage, Hex])[0];
  } catch {
    return [...out, "function"];
  }
  for (const k of QUOTE_FIELDS) {
    const a = quote[k];
    const b = expected[k];
    const same =
      typeof a === "bigint" || typeof b === "bigint"
        ? BigInt(a) === BigInt(b)
        : lower(String(a)) === lower(String(b));
    if (!same) out.push(`quote.${k}`);
  }
  return out;
}
