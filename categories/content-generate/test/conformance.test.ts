import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import {
  forbiddenFound,
  headingsOf,
  humanReviewPlugin,
  IMPLEMENTATION_FILES,
  LAUNCH_NOTE,
  wordsOf,
} from "../src/index.ts";

describe("human-review-v1 plugin conformance (content.generate)", () => {
  it("passes the conformance kit", async () => {
    const report = await checkConformance(humanReviewPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(13);
  });

  it("counts words, headings and forbidden terms as specified", () => {
    expect(headingsOf(LAUNCH_NOTE)).toEqual(["Tidewater", "Install", "Licence"]);
    expect(wordsOf("tide-table isn't 3 words")).toBe(4);
    expect(forbiddenFound("Results are GUARANTEED.", ["guaranteed"])).toEqual(["guaranteed"]);
    expect(forbiddenFound("unguaranteed", ["guaranteed"])).toEqual([]);
  });
});
