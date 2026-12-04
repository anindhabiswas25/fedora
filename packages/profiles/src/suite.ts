import { canonicalize, type Sha256Label, sha256Label } from "@fedora/domain";

/**
 * `api-replay-v1` test suite (PRD §18). A suite is data, not code: each test names a GET request on the
 * approved target, the expected status, an optional JSON Schema for the body and a timeout. Its identity
 * is suiteHash = sha256(JCS(suite)), which the agreement binds as `testSuiteHash`.
 */
export interface SuiteTest {
  testId: string;
  method: "GET";
  /** Relative path on the approved target, inside scope.pathPrefix. No query string. */
  path: string;
  expectStatus: number;
  /** JSON Schema (2020-12) the response body must satisfy when the status matches. */
  schema?: Record<string, unknown>;
  timeoutMs: number;
}

export interface Suite {
  type: "fedora.api-suite";
  schemaVersion: "1.0";
  suiteId: string;
  profile: "api-replay-v1";
  scope: { pathPrefix: string };
  tests: SuiteTest[];
}

export function suiteHash(suite: Suite): Sha256Label {
  return sha256Label(canonicalize(suite));
}

export type SuiteIssue =
  | "NO_TESTS"
  | "TOO_MANY_TESTS"
  | "DUPLICATE_TEST_ID"
  | "BAD_TEST_ID"
  | "METHOD_NOT_ALLOWED"
  | "PATH_OUT_OF_SCOPE"
  | "PATH_INVALID"
  | "TIMEOUT_OUT_OF_RANGE"
  | "STATUS_INVALID"
  | "WRONG_PROFILE";

export const MAX_TESTS = 50;
export const MAX_TIMEOUT_MS = 10_000;

/**
 * Scope rules a worker MUST enforce before touching a target. A suite that fails any of them is refused
 * outright: running part of it would be an unauthorized action.
 */
export function suiteIssues(suite: Suite): SuiteIssue[] {
  const issues = new Set<SuiteIssue>();
  if (suite.profile !== "api-replay-v1") issues.add("WRONG_PROFILE");
  if (!Array.isArray(suite.tests) || suite.tests.length === 0) issues.add("NO_TESTS");
  else if (suite.tests.length > MAX_TESTS) issues.add("TOO_MANY_TESTS");
  const prefix = suite.scope?.pathPrefix;
  const ids = new Set<string>();
  for (const t of suite.tests ?? []) {
    if (typeof t.testId !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(t.testId))
      issues.add("BAD_TEST_ID");
    if (ids.has(t.testId)) issues.add("DUPLICATE_TEST_ID");
    ids.add(t.testId);
    if (t.method !== "GET") issues.add("METHOD_NOT_ALLOWED");
    if (
      typeof t.path !== "string" ||
      !t.path.startsWith("/") ||
      t.path.includes("..") ||
      t.path.includes("//") ||
      t.path.includes("?") ||
      t.path.includes("#") ||
      t.path.includes("\\") ||
      /%2e|%2f|%5c/i.test(t.path)
    ) {
      issues.add("PATH_INVALID");
    } else if (
      typeof prefix !== "string" ||
      !prefix.startsWith("/") ||
      !t.path.startsWith(prefix)
    ) {
      issues.add("PATH_OUT_OF_SCOPE");
    }
    if (!Number.isInteger(t.timeoutMs) || t.timeoutMs < 100 || t.timeoutMs > MAX_TIMEOUT_MS)
      issues.add("TIMEOUT_OUT_OF_RANGE");
    if (!Number.isInteger(t.expectStatus) || t.expectStatus < 100 || t.expectStatus > 599)
      issues.add("STATUS_INVALID");
  }
  return [...issues];
}
