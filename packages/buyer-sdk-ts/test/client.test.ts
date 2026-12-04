import { describe, expect, it } from "vitest";
import { createBuyerClient, FedoraApiError } from "../src/index.ts";

/** PRD §22: "SDK retry uses same idempotency key, not a new jobId". */
type Seen = { url: string; method: string; key: string | null; auth: string | null };

function fakeFetch(
  responses: (number | "network")[],
  body: unknown = { quoteId: "quote_1", status: "SIGNED" },
) {
  const seen: Seen[] = [];
  let i = 0;
  const f = (async (url: string, init: RequestInit = {}) => {
    const h = new Headers(init.headers);
    seen.push({
      url,
      method: init.method ?? "GET",
      key: h.get("idempotency-key"),
      auth: h.get("authorization"),
    });
    const r = responses[Math.min(i++, responses.length - 1)] as number | "network";
    if (r === "network") throw new TypeError("fetch failed");
    const payload =
      r >= 400
        ? {
            code: r === 429 ? "RATE_LIMITED" : r >= 500 ? "CHAIN_UNAVAILABLE" : "BUDGET_EXCEEDED",
            message: "no",
            requestId: "req_9",
            retryable: r >= 500 || r === 429,
            details: { reasons: ["PER_JOB_CAP_EXCEEDED"] },
          }
        : body;
    return new Response(JSON.stringify(payload), { status: r });
  }) as typeof fetch;
  return { f, seen };
}

const req = {
  serviceVersionId: "sv_1",
  targetRef: "tgt_1",
  suiteId: "api-suite-v1",
  mandateId: `0x${"ab".repeat(32)}` as const,
  maxTotalBaseUnits: "2000000",
  requiredEvaluation: "api-replay-v1",
};

describe("buyer SDK", () => {
  it("retries network errors, 5xx and 429 with the SAME idempotency key", async () => {
    const { f, seen } = fakeFetch(["network", 503, 429, 202]);
    const c = createBuyerClient({
      apiUrl: "http://api.test",
      token: "t",
      fetch: f,
      maxAttempts: 4,
    });
    const q = await c.requestQuote(req);
    expect(q.quoteId).toBe("quote_1");
    expect(seen).toHaveLength(4);
    expect(new Set(seen.map((s) => s.key)).size).toBe(1);
    expect(seen[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a caller-supplied key makes a later call a replay", async () => {
    const { f, seen } = fakeFetch([202]);
    const c = createBuyerClient({ apiUrl: "http://api.test", token: "t", fetch: f });
    await c.requestQuote(req, { idempotencyKey: "k-1" });
    await c.requestQuote(req, { idempotencyKey: "k-1" });
    expect(seen.map((s) => s.key)).toEqual(["k-1", "k-1"]);
  });

  it("does not retry a policy denial, and types it", async () => {
    const { f, seen } = fakeFetch([403]);
    const c = createBuyerClient({ apiUrl: "http://api.test", token: "secret-token", fetch: f });
    const e = await c.requestQuote(req).catch((x) => x);
    expect(e).toBeInstanceOf(FedoraApiError);
    expect(e).toMatchObject({
      status: 403,
      code: "BUDGET_EXCEEDED",
      requestId: "req_9",
      retryable: false,
    });
    expect(e.reasons).toEqual(["PER_JOB_CAP_EXCEEDED"]);
    expect(String(e.message)).not.toContain("secret-token");
    expect(seen).toHaveLength(1);
  });

  it("gives up after maxAttempts", async () => {
    const { f, seen } = fakeFetch([503]);
    const c = createBuyerClient({
      apiUrl: "http://api.test",
      token: "t",
      fetch: f,
      maxAttempts: 3,
    });
    await expect(c.getJob(`0x${"12".repeat(32)}`)).rejects.toMatchObject({
      code: "CHAIN_UNAVAILABLE",
    });
    expect(seen).toHaveLength(3);
    expect(seen.every((s) => s.key === null)).toBe(true); // GETs carry no idempotency key
  });

  it("exchanges a service principal for a token and refreshes it once on 401", async () => {
    const seen: string[] = [];
    let tokens = 0;
    const f = (async (url: string, init: RequestInit = {}) => {
      seen.push(
        `${init.method ?? "GET"} ${new URL(url).pathname} ${new Headers(init.headers).get("authorization") ?? ""}`,
      );
      if (url.endsWith("/auth/token")) {
        tokens++;
        return new Response(
          JSON.stringify({
            token: `tok${tokens}`,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          }),
          { status: 201 },
        );
      }
      const auth = new Headers(init.headers).get("authorization");
      return auth === "Bearer tok1"
        ? new Response(
            JSON.stringify({
              code: "AUTH_REQUIRED",
              message: "expired",
              requestId: "r",
              retryable: false,
            }),
            { status: 401 },
          )
        : new Response(JSON.stringify({ data: [], nextCursor: null }), { status: 200 });
    }) as typeof fetch;
    const c = createBuyerClient({
      apiUrl: "http://api.test",
      principalId: "sp_1",
      clientSecret: "s",
      fetch: f,
    });
    expect(await c.listTargets()).toEqual({ data: [], nextCursor: null });
    expect(seen).toEqual([
      "POST /v1/auth/token ",
      "GET /v1/targets Bearer tok1",
      "POST /v1/auth/token ",
      "GET /v1/targets Bearer tok2",
    ]);
  });
});
