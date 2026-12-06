import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderSecurityMatrix, SECURITY_MATRIX } from "../src/security-matrix.ts";

const ROOT = path.join(import.meta.dirname, "../../..");
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("cross-category security matrix (plan Step 16, PRD v2 §23)", () => {
  it("every named test exists, by exact title, in the named file", () => {
    const missing: string[] = [];
    for (const row of SECURITY_MATRIX) {
      for (const ref of row.tests) {
        const src = readFileSync(path.join(ROOT, ref.file), "utf8");
        const title = new RegExp(`\\b(describe|it)\\(\\s*"${escapeRe(ref.name)}"`);
        if (!title.test(src)) missing.push(`${row.id}: ${ref.file}: ${ref.name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("a covered or partial row names at least one test; a gap explains itself", () => {
    for (const row of SECURITY_MATRIX) {
      if (row.status === "gap") expect(row.note, row.id).toBeTruthy();
      else expect(row.tests.length, row.id).toBeGreaterThan(0);
      if (row.status === "partial") expect(row.note, row.id).toBeTruthy();
    }
    expect(new Set(SECURITY_MATRIX.map((r) => r.id)).size).toBe(SECURITY_MATRIX.length);
  });

  it("docs/release-evidence/security-matrix.md is the rendered matrix", () => {
    const doc = readFileSync(path.join(ROOT, "docs/release-evidence/security-matrix.md"), "utf8");
    expect(doc).toBe(renderSecurityMatrix());
  });
});
