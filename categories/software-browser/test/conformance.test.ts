import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import { browserReplayPlugin, IMPLEMENTATION_FILES } from "../src/index.ts";

describe("browser-replay-v1 plugin conformance (TR-01, Q-01, Q-02)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(browserReplayPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(14);
  });
});
