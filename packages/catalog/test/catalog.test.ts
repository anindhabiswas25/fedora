import {
  CATALOG_STATUSES,
  canTransitionCatalog,
  catalogTransitionError,
  isHireableStatus,
} from "@fedora/domain";
import { validate } from "@fedora/schemas";
import { describe, expect, it } from "vitest";
import {
  CATEGORY_CATALOG,
  catalogEntry,
  LEGACY_V1_MAPPING,
  REVIEWED_PROFILES,
} from "../src/index.ts";

describe("reviewed category catalog (PRD v2 §4)", () => {
  it("has the 13 PRD v2 categories, each a valid v2 category document", () => {
    const ids = CATEGORY_CATALOG.map((e) => e.definition.categoryId);
    expect(new Set(ids).size).toBe(13);
    for (const e of CATEGORY_CATALOG) {
      const r = validate("v2/category", e.definition);
      expect(r.ok, `${e.definition.categoryId}: ${JSON.stringify(r)}`).toBe(true);
      expect(e.definition.allowedRiskTiers).not.toContain("restricted");
    }
  });

  it("labels a category tested only with evidence and a reviewed profile; the rest are planned (M-02)", () => {
    const reviewed = new Set(REVIEWED_PROFILES.map((p) => p.plugin.descriptor.profileId));
    for (const e of CATEGORY_CATALOG) {
      const id = e.definition.categoryId;
      if (id === "software.api") {
        expect(e.initialStatus).toBe("active_testnet");
        expect(e.initialEvidence).toMatch(/aevum-deployment\.md/);
      } else if (e.initialStatus === "tested_local") {
        // Tested locally only: cites its release evidence and has a reviewed default profile.
        expect(e.initialEvidence, id).toMatch(/docs\/release-evidence\/step-\d+-[a-z-]+\.md/);
        expect(reviewed.has(e.definition.defaultProfileId), id).toBe(true);
      } else if (e.initialStatus === "implemented") {
        // Built and reviewed, deliberately not hireable (software.code: ADR-011).
        expect(isHireableStatus(e.initialStatus)).toBe(false);
        expect(reviewed.has(e.definition.defaultProfileId), id).toBe(true);
      } else {
        expect(e.initialStatus, id).toBe("planned");
        expect(reviewed.has(e.definition.defaultProfileId), id).toBe(false);
        expect(isHireableStatus(e.initialStatus)).toBe(false);
      }
    }
  });

  it("backfills only the exact v1 API-replay pair, into a capability that exists", () => {
    expect(LEGACY_V1_MAPPING).toHaveLength(1);
    for (const m of LEGACY_V1_MAPPING) {
      const caps = catalogEntry(m.categoryId)?.definition.capabilities.map((c) => c.capabilityId);
      expect(caps).toContain(m.capabilityId);
      expect(catalogEntry(m.categoryId)?.definition.defaultProfileId).toBe(m.evaluationProfile);
    }
  });
});

describe("catalog status rules (ADR-010 §10)", () => {
  it("moves one gate at a time, suspends from anywhere and re-enters only by re-testing", () => {
    expect(canTransitionCatalog("planned", "implemented")).toBe(true);
    expect(canTransitionCatalog("planned", "tested_local")).toBe(false);
    expect(canTransitionCatalog("tested_aevum", "active_testnet")).toBe(true);
    expect(canTransitionCatalog("active_testnet", "tested_local")).toBe(false);
    for (const s of CATALOG_STATUSES) {
      if (s !== "suspended") expect(canTransitionCatalog(s, "suspended")).toBe(true);
    }
    expect(canTransitionCatalog("suspended", "tested_local")).toBe(true);
    expect(canTransitionCatalog("suspended", "active_testnet")).toBe(false);
  });

  it("needs evidence past implemented and never grants approved_pilot", () => {
    expect(catalogTransitionError("implemented", "tested_local", " ")).toMatch(/evidence/);
    expect(catalogTransitionError("implemented", "tested_local", "run 42")).toBeNull();
    expect(catalogTransitionError("active_testnet", "suspended", undefined)).toBeNull();
    expect(catalogTransitionError("active_testnet", "approved_pilot", "audit")).toMatch(/gates/);
    expect(isHireableStatus("planned")).toBe(false);
    expect(isHireableStatus("implemented")).toBe(false);
    expect(isHireableStatus("suspended")).toBe(false);
    expect(isHireableStatus("tested_local")).toBe(true);
  });
});
