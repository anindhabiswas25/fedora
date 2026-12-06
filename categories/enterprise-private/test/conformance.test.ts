import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import {
  aggregate,
  IMPLEMENTATION_FILES,
  PAYROLL_INPUT,
  SYNTHETIC_PAYROLL,
  tenantPolicyPlugin,
} from "../src/index.ts";

describe("tenant-policy-v1 plugin conformance (enterprise.private)", () => {
  it("passes the conformance kit", async () => {
    const report = await checkConformance(tenantPolicyPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(11);
  });

  it("aggregates exactly and suppresses groups below the threshold", () => {
    expect(aggregate(SYNTHETIC_PAYROLL, PAYROLL_INPUT)).toEqual({
      rows: 7,
      groups: [
        { key: "eng", count: 3, sums: { salary: "24800.5", bonus: "750.25" } },
        { key: "ops", count: 3, sums: { salary: "18300.75", bonus: "400" } },
      ],
      suppressedGroups: 1,
    });
  });
});
