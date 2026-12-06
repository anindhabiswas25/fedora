import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { startFixture } from "@fedora/staging-app";
import { describe, expect, it } from "vitest";
import { runCheck, targetProbe } from "../src/host.ts";
import { HEALTH_CHECKS, IMPLEMENTATION_FILES, monitorCheckPlugin } from "../src/index.ts";

describe("monitor-check-v1 plugin conformance (operations.monitor)", () => {
  it("passes the conformance kit", async () => {
    const report = await checkConformance(monitorCheckPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(12);
  });

  it("the reference check and the evaluator's probe agree against the real staging fixture, up and down", async () => {
    const f = await startFixture();
    try {
      const now = Math.floor(Date.now() / 1000);
      const r = await runCheck(f.baseUrl, HEALTH_CHECKS, now, true);
      expect(r.health).toBe("DEGRADED");
      expect(r.observations.map((o) => o.outcome)).toEqual(["OK", "OK", "HTTP_ERROR"]);
      f.setDown(true);
      const down = await runCheck(f.baseUrl, HEALTH_CHECKS, now, true);
      expect(down.health).toBe("DOWN");
      expect((await targetProbe(f.baseUrl, true).get("/api/health", 1000)).outcome).toBe(
        "UNREACHABLE",
      );
      // Without allowPrivate a loopback target is refused, never reported as an outage.
      await expect(targetProbe(f.baseUrl).get("/api/health", 1000)).rejects.toThrow(/refused/);
    } finally {
      await f.close();
    }
  });
});
