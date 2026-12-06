/** API error contract (PRD §21). The codes are frozen; adding one is a schema change. */
export const ERROR_CODES = {
  VALIDATION_FAILED: { status: 400, retryable: false },
  AUTH_REQUIRED: { status: 401, retryable: false },
  FORBIDDEN: { status: 403, retryable: false },
  TARGET_NOT_APPROVED: { status: 403, retryable: false },
  BUDGET_EXCEEDED: { status: 403, retryable: false },
  NOT_FOUND: { status: 404, retryable: false },
  STATE_CONFLICT: { status: 409, retryable: false },
  IDEMPOTENCY_CONFLICT: { status: 409, retryable: false },
  QUOTE_EXPIRED: { status: 409, retryable: false },
  DEADLINE_EXPIRED: { status: 409, retryable: false },
  NO_ELIGIBLE_SERVICE: { status: 422, retryable: false },
  EVIDENCE_MISMATCH: { status: 422, retryable: false },
  RATE_LIMITED: { status: 429, retryable: true },
  CHAIN_UNAVAILABLE: { status: 503, retryable: true },
  /** Unexpected server fault (added in Step 3). The message is generic; details go to logs only. */
  INTERNAL_ERROR: { status: 500, retryable: true },
} as const;

/** The frozen v1 codes: the only codes a /v1 response may carry (v1 `error.schema.json`). */
export type V1ErrorCode = keyof typeof ERROR_CODES;

/**
 * v2 additions (PRD v2 §21, `json/v2/error.schema.json`). Only /v2 routes return them; a /v1 route that
 * meets one answers with its v1 equivalent (`v1ErrorCode`). PRD v2's INVALID_SCHEMA, CONFLICT and
 * EVIDENCE_INVALID are the existing VALIDATION_FAILED, STATE_CONFLICT and EVIDENCE_MISMATCH.
 */
export const ERROR_CODES_V2 = {
  UNKNOWN_CATEGORY: { status: 422, retryable: false },
  PROFILE_NOT_ENABLED: { status: 422, retryable: false },
  SERVICE_NOT_QUALIFIED: { status: 422, retryable: false },
  QUALIFICATION_EXPIRED: { status: 422, retryable: false },
  DATA_SCOPE_DENIED: { status: 403, retryable: false },
  MANDATE_REVOKED: { status: 403, retryable: false },
  FUNDING_UNCONFIRMED: { status: 409, retryable: true },
  PROVIDER_TIMEOUT: { status: 409, retryable: false },
  REVIEW_REQUIRED: { status: 409, retryable: false },
  EVALUATOR_UNAVAILABLE: { status: 503, retryable: true },
  /** The intent is ambiguous: the caller must clarify; nothing is guessed or quoted (AI-T03). */
  CLARIFICATION_REQUIRED: { status: 422, retryable: false },
  /** The feature exists in the specification but is not enabled: never a silent success. */
  UNSUPPORTED_FEATURE: { status: 501, retryable: false },
} as const;

export type V2OnlyErrorCode = keyof typeof ERROR_CODES_V2;
export type ErrorCode = V1ErrorCode | V2OnlyErrorCode;

const ALL_ERROR_CODES: Record<ErrorCode, { status: number; retryable: boolean }> = {
  ...ERROR_CODES,
  ...ERROR_CODES_V2,
};

const V1_EQUIVALENT: Record<V2OnlyErrorCode, V1ErrorCode> = {
  UNKNOWN_CATEGORY: "NO_ELIGIBLE_SERVICE",
  PROFILE_NOT_ENABLED: "NO_ELIGIBLE_SERVICE",
  SERVICE_NOT_QUALIFIED: "NO_ELIGIBLE_SERVICE",
  QUALIFICATION_EXPIRED: "NO_ELIGIBLE_SERVICE",
  DATA_SCOPE_DENIED: "FORBIDDEN",
  MANDATE_REVOKED: "FORBIDDEN",
  FUNDING_UNCONFIRMED: "STATE_CONFLICT",
  PROVIDER_TIMEOUT: "DEADLINE_EXPIRED",
  REVIEW_REQUIRED: "STATE_CONFLICT",
  EVALUATOR_UNAVAILABLE: "INTERNAL_ERROR",
  CLARIFICATION_REQUIRED: "VALIDATION_FAILED",
  UNSUPPORTED_FEATURE: "VALIDATION_FAILED",
};

export function isV1ErrorCode(code: ErrorCode): code is V1ErrorCode {
  return code in ERROR_CODES;
}

/** The code a /v1 response must carry for `code`. */
export function v1ErrorCode(code: ErrorCode): V1ErrorCode {
  return isV1ErrorCode(code) ? code : V1_EQUIVALENT[code];
}

export function errorStatus(code: ErrorCode): { status: number; retryable: boolean } {
  return ALL_ERROR_CODES[code];
}

export interface ErrorObject {
  code: ErrorCode;
  message: string;
  requestId: string;
  retryable: boolean;
  details?: Record<string, unknown>;
}

export class FedoraError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "FedoraError";
    this.code = code;
    this.status = ALL_ERROR_CODES[code].status;
    this.retryable = ALL_ERROR_CODES[code].retryable;
    this.details = details;
  }

  /** Public error body. Never include raw provider errors or secrets in `details`. */
  toErrorObject(requestId: string): ErrorObject {
    return {
      code: this.code,
      message: this.message,
      requestId,
      retryable: this.retryable,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}
