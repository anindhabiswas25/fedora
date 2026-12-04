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

export type ErrorCode = keyof typeof ERROR_CODES;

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
    this.status = ERROR_CODES[code].status;
    this.retryable = ERROR_CODES[code].retryable;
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
