import { sha256Label } from "@fedora/domain";
import { API_HEALTHY_V1 } from "@fedora/profiles";
import { evidenceHash } from "@fedora/qday";
import { validate } from "@fedora/schemas";
import { startFixture } from "@fedora/staging-app";
import { describe, expect, it } from "vitest";
import { qualificationAgreement } from "../../../apps/evaluator/src/qualification/cases.ts";
import { executeJob } from "../src/index.ts";

describe("reference provider", () => {
  it("delivers a schema-valid evidence bundle whose hashes cover the exact bytes", async () => {
    const f = await startFixture();
    try {
      const agreement = qualificationAgreement(
        API_HEALTHY_V1,
        f.revision,
        Math.floor(Date.now() / 1000),
      );
      const res = await executeJob({ agreement, baseUrl: f.baseUrl, allowPrivate: true });
      if (res.kind !== "delivered") throw new Error("refused");
      const { manifest, files } = res.bundle;
      expect(validate("evidence-manifest", manifest).ok).toBe(true);
      expect(res.bundle.evidenceHash).toBe(evidenceHash(manifest));
      for (const file of manifest.files) {
        expect(file.sha256).toBe(sha256Label(files[file.name] as Uint8Array));
      }
      expect(res.bundle.results.observedRevision).toBe(f.revision);
      // Every request it made was a GET inside the approved /api/ scope (plus the revision probe).
      expect(
        f.requests.every(
          (r) =>
            r.method === "GET" && (r.path.startsWith("/api/") || r.path === "/__fixture/revision"),
        ),
      ).toBe(true);
    } finally {
      await f.close();
    }
  });

  it("refuses an unknown suite before contacting the target", async () => {
    const f = await startFixture();
    try {
      const agreement = qualificationAgreement(sha256Label("unpinned"), f.revision, 0);
      expect(await executeJob({ agreement, baseUrl: f.baseUrl, allowPrivate: true })).toEqual({
        kind: "refused",
        reasons: ["UNKNOWN_SUITE"],
      });
      expect(f.requests).toEqual([]);
    } finally {
      await f.close();
    }
  });
});
