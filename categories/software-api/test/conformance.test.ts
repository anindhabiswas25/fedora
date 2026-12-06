import { ProfileRegistry, profileRefOf } from "@fedora/plugin-sdk";
import { checkConformance } from "@fedora/plugin-sdk/conformance";
import { describe, expect, it } from "vitest";
import { API_REPLAY_V1, apiReplayPlugin, IMPLEMENTATION_FILES } from "../src/index.ts";

describe("api-replay-v1 plugin conformance (TR-01)", () => {
  it("passes the conformance kit: descriptor, schemas, code hash, gold set and tamper cases", async () => {
    const report = await checkConformance(apiReplayPlugin, {
      implementationFiles: IMPLEMENTATION_FILES,
    });
    expect(report.failures).toEqual([]);
    expect(report.cases).toHaveLength(13);
    expect(report.cases.filter((c) => c.decision === "ACCEPT").map((c) => c.id)).toEqual([
      "honest-healthy",
      "honest-defects",
    ]);
  });

  it("is found in a registry only by its exact reference", () => {
    const reg = new ProfileRegistry([apiReplayPlugin as never]);
    const ref = profileRefOf(API_REPLAY_V1);
    expect(reg.get(ref)).toBe(apiReplayPlugin);
    expect(reg.get({ ...ref, version: "1.0.1" })).toBeNull();
    expect(reg.get({ ...ref, hash: `0x${"11".repeat(32)}` })).toBeNull();
    expect(() => new ProfileRegistry([apiReplayPlugin as never, apiReplayPlugin as never])).toThrow(
      /duplicate/,
    );
  });
});
