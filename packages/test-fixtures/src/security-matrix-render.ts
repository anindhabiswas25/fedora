import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderSecurityMatrix } from "./security-matrix.ts";

/** Writes docs/release-evidence/security-matrix.md; with --check, fails if it is out of date. */
const target = path.join(import.meta.dirname, "../../../docs/release-evidence/security-matrix.md");
const text = renderSecurityMatrix();
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8") !== text) {
    console.error(
      "security-matrix.md is out of date: run node packages/test-fixtures/src/security-matrix-render.ts",
    );
    process.exit(1);
  }
} else writeFileSync(target, text);
