/**
 * Writes (or with --check, verifies) the golden vectors: typed-data-vectors/vectors.json (v1, frozen) and
 * typed-data-vectors/vectors-v2.json (ADR-010).
 * Usage: node packages/test-fixtures/src/generate-vectors.ts [--check]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { buildVectors } from "./vectors.ts";
import { buildVectorsV2 } from "./vectors-v2.ts";

const files = [
  { target: new URL("../typed-data-vectors/vectors.json", import.meta.url), build: buildVectors },
  {
    target: new URL("../typed-data-vectors/vectors-v2.json", import.meta.url),
    build: buildVectorsV2,
  },
];

let drift = false;
for (const { target, build } of files) {
  const text = `${JSON.stringify(await build(), null, 2)}\n`;
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(target, "utf8");
    } catch {
      // treated as drift below
    }
    if (current !== text) {
      console.error(
        `${target.pathname} drifted. Run \`pnpm vectors:generate\` and review the diff (ADR-003).`,
      );
      drift = true;
    }
  } else {
    writeFileSync(target, text);
    console.log(`wrote ${target.pathname}`);
  }
}
if (drift) process.exit(1);
if (process.argv.includes("--check")) console.log("golden vectors: up to date");
