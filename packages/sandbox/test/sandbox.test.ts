import { describe, expect, it } from "vitest";
import { detectRuntime, runInSandbox, SandboxUnavailable } from "../src/index.ts";

/**
 * ADR-011 sandbox properties, checked against a real container. Skipped where Docker is absent. On a host
 * without gVisor these run on runc with allowRunc, the local-test mode; the refusal without it is tested.
 */
const runtime = await detectRuntime();
const d = runtime ? describe : describe.skip;
const allowRunc = runtime === "runc";

d("hardened sandbox (ADR-011)", () => {
  it("refuses plain runc unless explicitly allowed", async () => {
    if (runtime !== "runc") return;
    await expect(runInSandbox({ files: {}, command: ["true"] })).rejects.toBeInstanceOf(
      SandboxUnavailable,
    );
  });

  it("runs as nobody with no network, a read-only filesystem and no capabilities", async () => {
    const probe = `
import os, socket
print("uid", os.getuid())
try:
    socket.create_connection(("1.1.1.1", 53), timeout=2); print("net", "open")
except OSError: print("net", "blocked")
for p in ("/work/x", "/etc/x", "/x"):
    try: open(p, "w").write("x"); print("write", p, "ok")
    except OSError: print("write", p, "denied")
print("caps", open("/proc/self/status").read().split("CapEff:")[1].split()[0])
`;
    const r = await runInSandbox({
      files: { "probe.py": probe },
      command: ["python3", "probe.py"],
      allowRunc,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain("uid 65534");
    expect(r.stdout).toContain("net blocked");
    expect(r.stdout).not.toMatch(/write .* ok/);
    expect(r.stdout).toContain("caps 0000000000000000");
  }, 60_000);

  it("kills a run at the time limit and caps output", async () => {
    const r = await runInSandbox({
      files: { "spin.py": "import sys\nsys.stdout.write('y' * 200000)\nwhile True: pass\n" },
      command: ["python3", "spin.py"],
      limits: { timeoutMs: 3_000, maxOutputBytes: 1_000 },
      allowRunc,
    });
    expect(r.timedOut).toBe(true);
    expect(r.exitCode).toBeNull();
    expect(r.stdout.length).toBeLessThanOrEqual(1_000);
  }, 60_000);

  it("rejects file paths that would escape the work dir", async () => {
    await expect(
      runInSandbox({ files: { "../evil.py": "x" }, command: ["true"], allowRunc }),
    ).rejects.toThrow(/unsafe path/);
  });

  it("contains a memory bomb, a fork bomb and a disk fill", async () => {
    const mem = await runInSandbox({
      files: { "m.py": "x = []\nwhile True: x.append(bytearray(32 * 1024 * 1024))\n" },
      command: ["python3", "m.py"],
      limits: { memoryMb: 128, timeoutMs: 20_000 },
      allowRunc,
    });
    expect(mem.exitCode, "memory bomb must not exit cleanly").not.toBe(0);
    // Under gVisor the process limit counts the sandbox kernel's own threads, so a fork bomb ends the
    // whole sandbox at once; under runc, fork() fails inside it. Either way it is contained, fast.
    const fork = await runInSandbox({
      files: {
        "f.py":
          "import os, time\nn = 0\ntry:\n    while True:\n        if os.fork() == 0:\n            time.sleep(60); os._exit(0)\n        n += 1\nexcept OSError:\n    print('blocked after', n)\n",
      },
      command: ["python3", "f.py"],
      limits: { timeoutMs: 20_000 },
      allowRunc,
    });
    expect(fork.timedOut, "a fork bomb must be stopped by the limits, not the timeout").toBe(false);
    if (fork.runtime === "runsc") expect(fork.exitCode).not.toBe(0);
    else expect(fork.stdout).toMatch(/blocked after/);
    const disk = await runInSandbox({
      files: {
        "d.py":
          "try:\n    open('/tmp/fill', 'wb').write(b'x' * 64 * 1024 * 1024)\n    print('wrote')\nexcept OSError as e:\n    print('blocked', e.errno)\n",
      },
      command: ["python3", "d.py"],
      allowRunc,
    });
    expect(disk.stdout).toContain("blocked");
  }, 120_000);
});
