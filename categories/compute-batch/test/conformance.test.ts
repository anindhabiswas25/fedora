import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import {
  computeReplayPlugin,
  IMPLEMENTATION_FILES,
  runComputation,
  SALES_STATS,
} from "../src/index.ts";

describe("compute-replay-v1 plugin conformance (TR-01, C-01)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(computeReplayPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(14);
  });

  it("computes the documented values exactly", () => {
    const r = runComputation(SALES_STATS).results as any;
    expect(r.columns.amount).toEqual({
      count: 7,
      sum: "337.3740",
      min: "-15.2500",
      max: "120.5000",
      mean: "48.1963",
      median: "42.1250",
      variance: "2395.1649",
      stddev: "48.9404",
    });
  });
});
