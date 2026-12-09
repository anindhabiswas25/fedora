"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** The API's error object (urn:fedora:schema:error:1), as the proxy passes it through. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId: string | null,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
  get reasons(): string[] {
    const r = this.details?.reasons;
    return Array.isArray(r) ? r.map(String) : [];
  }
}

/** UX PRD §9.3: what happened, whether money moved, and the next safe action. Never "no funds moved" unless known. */
const COPY: Record<string, string> = {
  NO_ELIGIBLE_SERVICE: "No active service meets these requirements. No funds were reserved.",
  BUDGET_EXCEEDED: "This request exceeds the remaining authorized budget.",
  QUOTE_EXPIRED: "The quote expired. Request a fresh quote before continuing.",
  DEADLINE_EXPIRED: "The deadline has passed for this action.",
  AUTH_REQUIRED: "Your session ended. Sign in again to continue.",
  FORBIDDEN: "You don't have permission to do this in this workspace.",
  NOT_FOUND: "Not found, or not visible to this workspace.",
  STATE_CONFLICT: "This record changed while you were working. Reload it and review the latest state.",
  IDEMPOTENCY_CONFLICT: "This action was already submitted with different details. Reload before trying again.",
  CHAIN_UNAVAILABLE: "Settlement status can't be confirmed right now. Check the existing transaction before retrying.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
  VALIDATION_FAILED: "Some details are not valid.",
  EVIDENCE_MISMATCH: "Delivery evidence did not match what was committed.",
  TARGET_NOT_APPROVED: "That target is not approved for this workspace.",
  INTERNAL_ERROR: "We couldn't confirm this action. Check its status before trying again.",
};
export function explain(e: unknown): string {
  if (e instanceof ApiError) {
    const base = COPY[e.code] ?? "We couldn't confirm this action. Check its status before trying again.";
    return e.code === "VALIDATION_FAILED" && e.message ? `${base} ${e.message}` : base;
  }
  return e instanceof Error ? e.message : "Something went wrong.";
}

export function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export interface CallOptions {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
  /** The workspace (organization) the call acts for; sent as Fedora-Org. */
  org?: string | null;
  /** Reuse the same key when retrying the same logical action, so the server applies it once. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export async function api<T = unknown>(path: string, o: CallOptions = {}): Promise<T> {
  const method = o.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json" };
  if (method !== "GET") {
    headers["x-fedora-client"] = "web";
    headers["idempotency-key"] = o.idempotencyKey ?? newIdempotencyKey();
  }
  if (o.body !== undefined) headers["content-type"] = "application/json";
  if (o.org) headers["x-fedora-org"] = o.org;
  let res: Response;
  try {
    res = await fetch(`/api/fedora${path}`, {
      method,
      headers,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      signal: o.signal,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "NETWORK_ERROR", "The network request failed. Nothing is known to have changed; check before retrying.", null);
  }
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const b = (data ?? {}) as { code?: string; message?: string; requestId?: string; details?: Record<string, unknown> };
    throw new ApiError(res.status, b.code ?? `HTTP_${res.status}`, b.message ?? `Request failed (${res.status})`, b.requestId ?? res.headers.get("x-request-id"), b.details);
  }
  return data as T;
}

function safeJson(t: string): unknown {
  try {
    return JSON.parse(t);
  } catch {
    return { raw: t };
  }
}

export interface ApiState<T> {
  data: T | null;
  error: ApiError | Error | null;
  loading: boolean;
  /** When the last good answer arrived (ms). A later failure keeps it, marked stale. */
  at: number | null;
  stale: boolean;
  reload: () => void;
}

/**
 * Reads a resource for the current workspace. A scope change aborts the request in flight; a failure after a
 * good answer keeps the last answer and marks it stale instead of blanking the page (UX PRD §10.2).
 */
export function useApi<T>(path: string | null, org: string | null | undefined, pollMs?: number): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [loading, setLoading] = useState<boolean>(!!path);
  const [at, setAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  const scope = `${org ?? ""}|${path ?? ""}`;
  const scopeRef = useRef(scope);

  useEffect(() => {
    if (scopeRef.current !== scope) {
      scopeRef.current = scope;
      setData(null);
      setAt(null);
    }
    if (!path) {
      setLoading(false);
      return;
    }
    const ac = new AbortController();
    setLoading(true);
    api<T>(path, { org, signal: ac.signal })
      .then((d) => {
        setData(d);
        setError(null);
        setAt(Date.now());
      })
      .catch((e) => {
        if ((e as Error).name !== "AbortError") setError(e as Error);
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [scope, path, org, tick]);

  useEffect(() => {
    if (!pollMs || !path) return;
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") setTick((x) => x + 1);
    }, pollMs);
    return () => window.clearInterval(t);
  }, [pollMs, path]);

  const reload = useCallback(() => setTick((x) => x + 1), []);
  return { data, error, loading, at, stale: !!error && data !== null, reload };
}
