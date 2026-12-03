/**
 * Writes (or with --check, verifies) typed-data-vectors/vectors.json.
 * Usage: node packages/test-fixtures/src/generate-vectors.ts [--check]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { buildVectors } from "./vectors.ts";

const target = new URL("../typed-data-vectors/vectors.json", import.meta.url);
const vectors = await buildVectors();
const text = `${JSON.stringify(vectors, null, 2)}\n`;

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    // treated as drift below
  }
  if (current !== text) {
    console.error(
      "Golden vectors drifted. Run `pnpm vectors:generate` and review the diff (ADR-003).",
    );
    process.exit(1);
  }
  console.log("golden vectors: up to date");
} else {
  writeFileSync(target, text);
  console.log(`wrote ${target.pathname}`);
}
