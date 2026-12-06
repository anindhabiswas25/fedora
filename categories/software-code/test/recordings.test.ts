import { evaluateWithProfile } from "@fedora/plugin-sdk";
import { detectRuntime, runInSandbox } from "@fedora/sandbox";
import { describe, expect, it } from "vitest";
import { GOLD, request, runKey } from "../src/gold.ts";
import { codeTestPlugin } from "../src/index.ts";
import recordings from "../src/recordings.json" with { type: "json" };
import type { SandboxRun } from "../src/verify.ts";

/**
 * The gold replay is only as good as its recordings: re-run every gold case in REAL sandbox containers
 * and require the same verdicts and the same recorded outputs. Skipped where Docker is absent.
 */
const runtime = await detectRuntime();
const d = runtime ? describe : describe.skip;

d("code-test-v1 recordings match real sandbox runs", () => {
  it("every gold case, live", async () => {
    const seen = new Set<string>();
    const live = {
      async run(files: Record<string, string>, command: string[]): Promise<SandboxRun> {
        const r = await runInSandbox({
          files,
          command,
          allowRunc: runtime === "runc",
          limits: { timeoutMs: 10_000 },
        });
        const key = runKey(files, command);
        seen.add(key);
        const rec = (recordings as Record<string, SandboxRun>)[key];
        expect(rec, `recording for ${command.join(" ")}`).toBeDefined();
        expect(r.stdout.trimEnd().split("\n").pop()).toBe(rec?.stdout.trimEnd().split("\n").pop());
        return { exitCode: r.exitCode, stdout: r.stdout, timedOut: r.timedOut, runtime: r.runtime };
      },
    };
    for (const [id, , decision, reasonCode, delivery] of GOLD) {
      const res = await evaluateWithProfile(codeTestPlugin, request(id, delivery, live));
      expect([res.decision, res.record.reasonCode], id).toEqual([decision, reasonCode]);
    }
    expect(seen.size).toBe(Object.keys(recordings).length);
  }, 300_000);
});
