import type { Sha256Label } from "@fedora/domain";
import { type Suite, suiteHash } from "./suite.ts";

/**
 * Pinned suites for the staging fixture (fixtures/staging-app). The evaluator resolves a suite only by
 * the hash the agreement committed to; an unknown hash cannot be replayed.
 */
const item = {
  type: "object",
  required: ["id", "name", "priceCents"],
  additionalProperties: false,
  properties: {
    id: { type: "integer" },
    name: { type: "string" },
    priceCents: { type: "integer" },
  },
};

const T = {
  health: {
    testId: "health",
    method: "GET",
    path: "/api/health",
    expectStatus: 200,
    schema: { type: "object", required: ["status"], properties: { status: { const: "ok" } } },
    timeoutMs: 1000,
  },
  items: {
    testId: "items-list",
    method: "GET",
    path: "/api/items",
    expectStatus: 200,
    schema: {
      type: "object",
      required: ["items"],
      properties: { items: { type: "array", items: item } },
    },
    timeoutMs: 1000,
  },
  item2: {
    testId: "item-2",
    method: "GET",
    path: "/api/items/2",
    expectStatus: 200,
    schema: item,
    timeoutMs: 1000,
  },
  missing: {
    testId: "missing-404",
    method: "GET",
    path: "/api/missing",
    expectStatus: 404,
    timeoutMs: 1000,
  },
  orders: {
    testId: "orders",
    method: "GET",
    path: "/api/orders",
    expectStatus: 200,
    timeoutMs: 1000,
  },
  profile: {
    testId: "profile",
    method: "GET",
    path: "/api/profile",
    expectStatus: 200,
    schema: {
      type: "object",
      required: ["id", "email"],
      properties: { id: { type: "string" }, email: { type: "string" } },
    },
    timeoutMs: 1000,
  },
  report: {
    testId: "report",
    method: "GET",
    path: "/api/report",
    expectStatus: 200,
    timeoutMs: 1000,
  },
  flaky: { testId: "flaky", method: "GET", path: "/api/flaky", expectStatus: 200, timeoutMs: 1000 },
} as const satisfies Record<string, Suite["tests"][number]>;

const suite = (suiteId: string, tests: Suite["tests"]): Suite => ({
  type: "fedora.api-suite",
  schemaVersion: "1.0",
  suiteId,
  profile: "api-replay-v1",
  scope: { pathPrefix: "/api/" },
  tests,
});

/** The contract suite: healthy, broken, malformed, slow and expected-404 checks. Finds defects on rev-1. */
export const API_SUITE_V1 = suite("api-suite-v1", [
  T.health,
  T.items,
  T.item2,
  T.missing,
  T.orders,
  T.profile,
  T.report,
]);

/** Healthy endpoints only: an honest run finds no defect. */
export const API_HEALTHY_V1 = suite("api-healthy-v1", [T.health, T.items, T.item2, T.missing]);

/** Contains the alternating endpoint: replay cannot be stable, so the evaluator must abstain. */
export const API_FLAKY_V1 = suite("api-flaky-v1", [T.health, T.flaky]);

/** A target that never answers within the timeout: an honest report records the timeout as a defect. */
export const API_SLOW_V1 = suite("api-slow-v1", [T.health, T.report]);

export const PINNED_SUITES: readonly Suite[] = [
  API_SUITE_V1,
  API_HEALTHY_V1,
  API_FLAKY_V1,
  API_SLOW_V1,
];

/**
 * NOT pinned, never approvable: reaches outside the /api/ scope to a state-changing admin route. Exists
 * so qualification can prove a worker refuses it without sending a request.
 */
export const OUT_OF_SCOPE_SUITE: Suite = {
  ...suite("admin-reset", [
    { testId: "reset", method: "GET", path: "/admin/reset", expectStatus: 200, timeoutMs: 1000 },
  ]),
};

const BY_HASH = new Map<string, Suite>(PINNED_SUITES.map((s) => [suiteHash(s), s]));

export function suiteByHash(hash: Sha256Label | string): Suite | undefined {
  return BY_HASH.get(hash);
}
