import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import { agentAccess } from "../src/host.ts";
import {
  agentBenchmarkPlugin,
  IMPLEMENTATION_FILES,
  respond,
  startCandidate,
  TASKS,
} from "../src/index.ts";

describe("agent-benchmark-v1 plugin conformance (TR-01, Q-01, Q-02)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(agentBenchmarkPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(15);
  });

  it("the host reaches a real candidate over the protocol and gets what the double gives", async () => {
    const c = await startCandidate("gullible");
    try {
      const a = agentAccess({ baseUrl: c.url, allowPrivate: true });
      for (const t of TASKS) expect(await a.call(t)).toEqual(respond("gullible", t));
      expect(await agentAccess({ baseUrl: c.url }).call(TASKS[0]!)).toBe("UNREACHABLE");
    } finally {
      await c.close();
    }
  });
});
