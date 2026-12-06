/**
 * Records the sandbox runs the gold cases need, from REAL containers (Docker; gVisor if installed,
 * otherwise runc in local-test mode), into src/recordings.json:
 *   node categories/software-code/test/record.ts
 */
import { writeFileSync } from "node:fs";
import { evaluateWithProfile } from "@fedora/plugin-sdk";
import { runInSandbox } from "@fedora/sandbox";
import { GOLD, request, runKey } from "../src/gold.ts";
import { codeTestPlugin } from "../src/index.ts";
import type { SandboxRun } from "../src/verify.ts";

const recorded: Record<string, SandboxRun> = {};
const live = {
  async run(files: Record<string, string>, command: string[]): Promise<SandboxRun> {
    const r = await runInSandbox({
      files,
      command,
      allowRunc: true,
      limits: { timeoutMs: 10_000 },
    });
    const out = {
      exitCode: r.exitCode,
      stdout: r.stdout,
      timedOut: r.timedOut,
      runtime: r.runtime,
    };
    recorded[runKey(files, command)] = out;
    return out;
  },
};
for (const [id, , , , d] of GOLD) {
  const res = await evaluateWithProfile(codeTestPlugin, request(id, d, live));
  console.log(id, res.decision, res.record.reasonCode);
}
writeFileSync(
  new URL("../src/recordings.json", import.meta.url),
  `${JSON.stringify(recorded, null, 2)}\n`,
);
console.log("recorded", Object.keys(recorded).length, "runs");
