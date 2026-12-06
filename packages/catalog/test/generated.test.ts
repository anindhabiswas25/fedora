import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { catalogRows, type RegistrySnapshot, renderCapabilityCatalog } from "../src/generated.ts";

const root = path.join(import.meta.dirname, "../../..");
const snapshot = JSON.parse(
  readFileSync(path.join(root, "docs/release-evidence/aevum-registry-snapshot.json"), "utf8"),
) as RegistrySnapshot;

describe("generated capability catalog (plan Step 16)", () => {
  it("docs/capability-catalog.md is the catalog rendered from the code and the committed snapshot", () => {
    expect(readFileSync(path.join(root, "docs/capability-catalog.md"), "utf8")).toBe(
      renderCapabilityCatalog(snapshot),
    );
  });

  it("a registry status never lowers a code seed, and a planned seed stays planned without evidence", () => {
    const rows = catalogRows({
      ...snapshot,
      categories: [
        { categoryId: "data.transform", status: "planned", evidence: null, updatedAt: "x" },
        { categoryId: "compute.batch", status: "tested_aevum", evidence: "report", updatedAt: "x" },
      ],
    });
    const by = Object.fromEntries(rows.map((r) => [r.categoryId, r]));
    expect(by["data.transform"]?.label).toBe("TESTED_LOCAL");
    expect(by["compute.batch"]?.label).toBe("TESTED_AEVUM");
    expect(by["operations.workflow"]?.label).toBe("PLANNED");
  });

  it("a suspension in the registry wins over any seed", () => {
    const rows = catalogRows({
      ...snapshot,
      categories: [
        { categoryId: "software.api", status: "suspended", evidence: "incident", updatedAt: "x" },
      ],
    });
    expect(rows.find((r) => r.categoryId === "software.api")?.label).toBe("SUSPENDED");
  });

  it("every category lists the gates it still misses; none claims audit or production", () => {
    for (const r of catalogRows(snapshot)) {
      expect(r.missingGates).toContain("independent security audit");
      expect(r.label).not.toBe("APPROVED_PILOT");
    }
  });
});
