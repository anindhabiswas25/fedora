import { payloadIssues } from "@fedora/plugin-sdk";
import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import { dataProvenancePlugin, IMPLEMENTATION_FILES, PROVENANCE_SCHEMAS } from "../src/index.ts";

describe("data-provenance-v1 plugin conformance (TR-01, D-03)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(dataProvenancePlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(15);
  });

  it("makes an unlicensed source ineligible before any quote (D-03)", () => {
    const input = {
      sources: [
        {
          sourceId: "scraped",
          baseUrl: "https://shop.example",
          license: "unknown",
          sourceKey: "0x000000000000000000000000000000000000dEaD",
        },
      ],
      query: { recordType: "price", fields: ["sku"], maxAgeSeconds: 3600, limit: 5 },
    };
    expect(payloadIssues(PROVENANCE_SCHEMAS.input, input).join(" ")).toMatch(/license/);
    expect(
      payloadIssues(PROVENANCE_SCHEMAS.input, {
        ...input,
        sources: [{ ...input.sources[0], license: "owned" }],
      }),
    ).toEqual([]);
  });
});
