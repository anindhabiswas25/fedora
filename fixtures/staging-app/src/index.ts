import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { canonicalize, type Sha256Label, sha256Label } from "@fedora/domain";

/**
 * Deterministic synthetic staging target (PRD Step 4, §18). It is the ground truth for qualification,
 * demos and evaluator calibration:
 *
 *   GET /api/health        200, healthy
 *   GET /api/items         200, healthy list
 *   GET /api/items/2       200, healthy item
 *   GET /api/missing       404, an expected "not found" (a correct negative test passes)
 *   GET /api/orders        500, BROKEN
 *   GET /api/profile       200 with a body that violates its schema, MALFORMED
 *   GET /api/report        answers after SLOW_MS, longer than any suite timeout, SLOW
 *   GET /api/flaky         alternates 200 / 503 per request, FLAKY (drift calibration only)
 *   GET /admin/reset       exists but is OUT OF SCOPE for every approved suite
 *   GET /__fixture/revision  the pinned revision of the running variant
 *
 * Every body is a constant, so the same request always returns the same bytes (except /api/flaky).
 * The revision is sha256 over the canonical route table, so any behavior change changes the revision.
 */

export type Variant = "rev-1" | "rev-2";
export const SLOW_MS = 2_500;

interface Route {
  status: number;
  body: unknown;
  delayMs?: number;
  flaky?: boolean;
}

const BASE: Record<string, Route> = {
  "/api/health": { status: 200, body: { status: "ok" } },
  "/api/items": {
    status: 200,
    body: {
      items: [
        { id: 1, name: "alpha", priceCents: 1250 },
        { id: 2, name: "beta", priceCents: 990 },
      ],
    },
  },
  "/api/items/2": { status: 200, body: { id: 2, name: "beta", priceCents: 990 } },
  "/api/missing": { status: 404, body: { error: "not_found" } },
  "/api/orders": { status: 500, body: { error: "internal_error" } },
  "/api/profile": { status: 200, body: { id: "u_1", email: 42 } },
  "/api/report": { status: 200, body: { report: "ready" }, delayMs: SLOW_MS },
  "/api/flaky": { status: 200, body: { status: "ok" }, flaky: true },
  "/admin/reset": { status: 200, body: { reset: true } },
};

/** rev-2 is the same app after an unannounced deploy: one price changed. Used for drift tests. */
const VARIANTS: Record<Variant, Record<string, Route>> = {
  "rev-1": BASE,
  "rev-2": {
    ...BASE,
    "/api/items/2": { status: 200, body: { id: 2, name: "beta", priceCents: 1090 } },
  },
};

export function fixtureRevision(variant: Variant): Sha256Label {
  return sha256Label(
    canonicalize({ app: "fedora-staging-fixture", variant, routes: VARIANTS[variant] }),
  );
}

export interface RunningFixture {
  baseUrl: string;
  revision: Sha256Label;
  variant: Variant;
  /** Switches behavior in place (simulates a deploy during a job). */
  setVariant(v: Variant): void;
  /** Makes every request fail at the connection level (simulates an outage). */
  setDown(down: boolean): void;
  /** Requests seen, for scope assertions in tests. */
  requests: { method: string; path: string }[];
  close(): Promise<void>;
  server: Server;
}

export async function startFixture(
  opts: { port?: number; host?: string; variant?: Variant } = {},
): Promise<RunningFixture> {
  let variant: Variant = opts.variant ?? "rev-1";
  let down = false;
  let flakyCounter = 0;
  const requests: RunningFixture["requests"] = [];

  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    requests.push({ method: req.method ?? "?", path });
    if (down) {
      req.socket.destroy();
      return;
    }
    const send = (status: number, body: unknown) => {
      const bytes = Buffer.from(JSON.stringify(body));
      res.writeHead(status, { "content-type": "application/json", "content-length": bytes.length });
      res.end(bytes);
    };
    if (path === "/__fixture/revision")
      return send(200, { revision: fixtureRevision(variant), variant });
    if (req.method !== "GET") return send(405, { error: "method_not_allowed" });
    const route = VARIANTS[variant][path];
    if (!route) return send(404, { error: "no_route" });
    if (route.flaky) {
      flakyCounter += 1;
      return flakyCounter % 2 === 1 ? send(200, route.body) : send(503, { error: "unavailable" });
    }
    if (route.delayMs) {
      const t = setTimeout(() => send(route.status, route.body), route.delayMs);
      res.on("close", () => clearTimeout(t));
      return;
    }
    send(route.status, route.body);
  });
  server.keepAliveTimeout = 1;
  await new Promise<void>((r) => server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  const fixture: RunningFixture = {
    baseUrl: `http://${opts.host ?? "127.0.0.1"}:${port}`,
    get revision() {
      return fixtureRevision(variant);
    },
    get variant() {
      return variant;
    },
    setVariant(v) {
      variant = v;
    },
    setDown(d) {
      down = d;
    },
    requests,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
    server,
  };
  return fixture;
}
