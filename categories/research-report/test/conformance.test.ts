import { payloadIssues } from "@fedora/plugin-sdk";
import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import {
  HARBOR_QUESTION,
  IMPLEMENTATION_FILES,
  RESEARCH_SCHEMAS,
  researchSourcePlugin,
} from "../src/index.ts";

describe("research-source-v1 plugin conformance (TR-01, R-01, H-01)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(researchSourcePlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(16);
  });

  it("refuses a request for an unlicensed source before any quote", () => {
    const bad = {
      ...HARBOR_QUESTION,
      sources: [{ ...HARBOR_QUESTION.sources[0], license: "all-rights-reserved" }],
    };
    expect(payloadIssues(RESEARCH_SCHEMAS.input, bad).join(" ")).toMatch(/license/);
    expect(payloadIssues(RESEARCH_SCHEMAS.input, HARBOR_QUESTION)).toEqual([]);
  });
});
