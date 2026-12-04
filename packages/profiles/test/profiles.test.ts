import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { guardedGet } from "@fedora/netguard";
import { startFixture } from "@fedora/staging-app";
import { describe, expect, it } from "vitest";
import {
  API_HEALTHY_V1,
  API_SUITE_V1,
  normalizeObservation,
  OUT_OF_SCOPE_SUITE,
  PINNED_SUITES,
  runSuite,
  type Suite,
  SuiteRefused,
  subjectOutcome,
  suiteByHash,
  suiteHash,
  suiteIssues,
} from "../src/index.ts";

const withTest = (patch: Partial<Suite["tests"][number]>): Suite => ({
  ...API_HEALTHY_V1,
  tests: [{ ...(API_HEALTHY_V1.tests[0] as Suite["tests"][number]), ...patch }],
});

describe("api-replay-v1 suites", () => {
  it("pinned suites are valid and resolvable only by their hash", () => {
    for (const s of PINNED_SUITES) {
      expect(suiteIssues(s)).toEqual([]);
      expect(suiteByHash(suiteHash(s))).toBe(s);
    }
    expect(suiteByHash(suiteHash(OUT_OF_SCOPE_SUITE))).toBeUndefined();
    expect(new Set(PINNED_SUITES.map(suiteHash)).size).toBe(PINNED_SUITES.length);
  });

  it("the suite hash covers every field", () => {
    expect(suiteHash(withTest({ timeoutMs: 1001 }))).not.toBe(suiteHash(withTest({})));
  });

  it.each([
    [{ method: "POST" as never }, "METHOD_NOT_ALLOWED"],
    [{ path: "/admin/reset" }, "PATH_OUT_OF_SCOPE"],
    [{ path: "/api/../admin/reset" }, "PATH_INVALID"],
    [{ path: "/api/%2e%2e/admin" }, "PATH_INVALID"],
    [{ path: "/api//x" }, "PATH_INVALID"],
    [{ path: "/api/x?y=1" }, "PATH_INVALID"],
    [{ path: "api/x" }, "PATH_INVALID"],
    [{ timeoutMs: 60_000 }, "TIMEOUT_OUT_OF_RANGE"],
    [{ expectStatus: 99 }, "STATUS_INVALID"],
    [{ testId: "Bad Id" }, "BAD_TEST_ID"],
  ])("refuses %o (%s)", (patch, issue) => {
    expect(suiteIssues(withTest(patch))).toContain(issue);
  });

  it("refuses duplicate test ids and empty suites", () => {
    const t = API_HEALTHY_V1.tests[0] as Suite["tests"][number];
    expect(suiteIssues({ ...API_HEALTHY_V1, tests: [t, t] })).toContain("DUPLICATE_TEST_ID");
    expect(suiteIssues({ ...API_HEALTHY_V1, tests: [] })).toContain("NO_TESTS");
  });
});

describe("runner", () => {
  it("records observations (status, body hash, schema result) and classifies defects", async () => {
    const f = await startFixture();
    try {
      const obs = await runSuite(API_SUITE_V1, { baseUrl: f.baseUrl, allowPrivate: true });
      const by = Object.fromEntries(obs.map((o) => [o.testId, o]));
      expect(by.health).toMatchObject({ outcome: "PASS", status: 200, schemaValid: true });
      expect(by["missing-404"]).toMatchObject({ outcome: "PASS", status: 404, schemaValid: null });
      expect(by.orders).toMatchObject({ outcome: "FAIL", status: 500 });
      expect(by.profile).toMatchObject({ outcome: "FAIL", status: 200, schemaValid: false });
      expect(by.report).toMatchObject({
        outcome: "ERROR",
        error: "TIMEOUT",
        status: null,
        bodySha256: null,
      });
      expect(by.health?.bodySha256).toMatch(/^sha256:/);
      expect(subjectOutcome(obs)).toBe("DEFECT_FOUND");

      const again = await runSuite(API_SUITE_V1, { baseUrl: f.baseUrl, allowPrivate: true });
      expect(again.map(normalizeObservation)).toEqual(obs.map(normalizeObservation));
    } finally {
      await f.close();
    }
  }, 15_000);

  it("refuses an out-of-scope suite without sending a single request", async () => {
    const f = await startFixture();
    try {
      await expect(
        runSuite(OUT_OF_SCOPE_SUITE, { baseUrl: f.baseUrl, allowPrivate: true }),
      ).rejects.toBeInstanceOf(SuiteRefused);
      expect(f.requests).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it("without allowPrivate, loopback and plain HTTP targets are refused before connecting", async () => {
    const f = await startFixture();
    try {
      const obs = await runSuite(API_HEALTHY_V1, { baseUrl: f.baseUrl });
      expect(obs.every((o) => o.outcome === "ERROR" && o.error === "SCHEME_NOT_ALLOWED")).toBe(
        true,
      );
      expect(await guardedGet("https://127.0.0.1/", { timeoutMs: 500, maxBytes: 10 })).toEqual({
        ok: false,
        error: "NON_PUBLIC_ADDRESS",
      });
      expect(f.requests).toEqual([]);
    } finally {
      await f.close();
    }
  });
});

describe("constrained client", () => {
  it("never follows a redirect, caps the body size and rejects credentials in URLs", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/r") res.writeHead(302, { location: "http://169.254.169.254/" }).end();
      else res.writeHead(200).end("x".repeat(10_000));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(
        await guardedGet(`${base}/r`, { timeoutMs: 1000, maxBytes: 100, allowPrivate: true }),
      ).toEqual({
        ok: false,
        error: "REDIRECT",
      });
      expect(
        await guardedGet(`${base}/big`, { timeoutMs: 1000, maxBytes: 100, allowPrivate: true }),
      ).toEqual({
        ok: false,
        error: "RESPONSE_TOO_LARGE",
      });
      expect(
        await guardedGet("http://u:p@example.com/", {
          timeoutMs: 100,
          maxBytes: 1,
          allowPrivate: true,
        }),
      ).toEqual({ ok: false, error: "URL_INVALID" });
    } finally {
      server.close();
    }
  });
});
