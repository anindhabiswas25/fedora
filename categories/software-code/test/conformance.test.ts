import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import { codeTestPlugin, IMPLEMENTATION_FILES } from "../src/index.ts";

describe("code-test-v1 plugin conformance (TR-01, Q-01, Q-02, Q-03)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(codeTestPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(15);
  });
});
