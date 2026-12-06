import { ProfileRegistry, profileRefOf } from "@fedora/plugin-sdk";
import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import { DATA_TRANSFORM_V1, dataTransformPlugin, IMPLEMENTATION_FILES } from "../src/index.ts";

describe("data-transform-v1 plugin conformance (TR-01, D-01, D-02)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(dataTransformPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(16);
    expect(report.cases.filter((c) => c.decision === "ACCEPT").map((c) => c.id)).toEqual([
      "honest-customers",
      "honest-products",
      "honest-all-invalid",
    ]);
  });

  it("sits beside api-replay-v1 in one registry, found only by exact reference", () => {
    const reg = new ProfileRegistry([dataTransformPlugin as never]);
    const ref = profileRefOf(DATA_TRANSFORM_V1);
    expect(reg.get(ref)).toBe(dataTransformPlugin);
    expect(reg.get({ ...ref, version: "1.0.1" })).toBeNull();
  });
});
