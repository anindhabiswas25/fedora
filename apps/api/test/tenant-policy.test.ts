import { describe, expect, it } from "vitest";
import {
  exportRefusal,
  policyExclusions,
  policyIssues,
  type TenantPolicy,
  v1PolicyExclusions,
} from "../src/tenant-policy.ts";

const base: TenantPolicy = {
  type: "fedora.tenant-policy",
  schemaVersion: "1.0",
  exportDestinations: [
    { origin: "https://bucket.example", classification: "public", maxDataClass: "public" },
    {
      origin: "https://vault.corp.example",
      classification: "tenant-private",
      maxDataClass: "confidential",
    },
  ],
};

describe("tenant policy (Step 13)", () => {
  it("E-03: non-public evidence never goes to a public destination; only listed origins; class ceilings", () => {
    expect(exportRefusal(base, "https://bucket.example/x", "public")).toBeNull();
    expect(exportRefusal(base, "https://bucket.example/x", "internal")).toBe(
      "PRIVATE_EVIDENCE_TO_PUBLIC_ENDPOINT",
    );
    expect(exportRefusal(base, "https://vault.corp.example/in", "confidential")).toBeNull();
    expect(exportRefusal(base, "https://vault.corp.example/in", "restricted")).toBe(
      "DATA_CLASS_EXCEEDS_DESTINATION",
    );
    expect(exportRefusal(base, "https://elsewhere.example/", "public")).toBe(
      "DESTINATION_NOT_APPROVED",
    );
    expect(exportRefusal(base, "http://bucket.example/x", "public")).toBe("DESTINATION_INVALID");
    expect(exportRefusal(base, "https://user:pw@bucket.example/x", "public")).toBe(
      "DESTINATION_INVALID",
    );
    // Look-alike origins do not match.
    expect(exportRefusal(base, "https://bucket.example.evil.test/x", "public")).toBe(
      "DESTINATION_NOT_APPROVED",
    );
  });

  it("a policy cannot declare a public destination for non-public evidence, or plain http", () => {
    expect(
      policyIssues({
        ...base,
        exportDestinations: [
          { origin: "https://b.example", classification: "public", maxDataClass: "internal" },
        ],
      }),
    ).toEqual(["https://b.example: a public destination may receive public evidence only"]);
    expect(
      policyIssues({
        ...base,
        exportDestinations: [
          {
            origin: "http://127.0.0.1:9",
            classification: "tenant-private",
            maxDataClass: "internal",
          },
        ],
      }),
    ).toEqual(["http://127.0.0.1:9: destinations must be https"]);
    expect(policyIssues({ ...base, extra: 1 })).not.toEqual([]);
  });

  it("allowlists: absent means unrestricted, a list restricts", () => {
    const v = {
      id: "sv_1",
      org_id: "org_p",
      category_id: "compute.batch",
      runtime_tier: "external",
      profiles: [{ id: "compute-replay-v1" }],
    };
    expect(policyExclusions(base, v, null)).toEqual([]);
    expect(
      policyExclusions(
        {
          ...base,
          allowedCategories: ["data.transform"],
          allowedProviderOrgIds: [],
          allowedRuntimeTiers: ["private"],
          allowedProfiles: ["x"],
        },
        v,
        null,
      ),
    ).toEqual([
      "TENANT_POLICY_CATEGORY",
      "TENANT_POLICY_PROVIDER",
      "TENANT_POLICY_RUNTIME",
      "TENANT_POLICY_PROFILE",
    ]);
  });

  it("v1 routes get the same allowlists (no bypass through /v1/quotes or v1 mandates)", () => {
    const c = { serviceVersionId: "sv_v1", orgId: "org_p", manifest: { runtimeTier: "external" } };
    expect(v1PolicyExclusions(base, c, "public")).toEqual([]);
    expect(
      v1PolicyExclusions(
        { ...base, allowedCategories: ["compute.batch"], maxDataClass: "public" },
        c,
        "internal",
      ),
    ).toEqual(["TENANT_POLICY_CATEGORY", "TENANT_POLICY_DATA_CLASS"]);
    expect(
      v1PolicyExclusions({ ...base, allowedProviderOrgIds: ["org_other"] }, c, "public"),
    ).toEqual(["TENANT_POLICY_PROVIDER"]);
  });

  it("a private-only policy is not satisfied by a public service that declares a private runtime", () => {
    const p = { ...base, allowedRuntimeTiers: ["private" as const] };
    const v = {
      id: "sv_1",
      org_id: "org_p",
      category_id: "x.y",
      runtime_tier: "private",
      profiles: [{ id: "p" }],
    };
    expect(policyExclusions(p, { ...v, visibility: "public" }, null)).toEqual([
      "TENANT_POLICY_RUNTIME",
    ]);
    expect(policyExclusions(p, { ...v, visibility: "private" }, null)).toEqual([]);
    // v1 rows are external whatever their manifest declares.
    expect(
      v1PolicyExclusions(
        p,
        {
          serviceVersionId: "sv_v1",
          orgId: "org_p",
          manifest: { runtimeTier: "private" },
        } as never,
        "public",
      ),
    ).toEqual(["TENANT_POLICY_RUNTIME"]);
  });
});
