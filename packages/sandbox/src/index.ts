/**
 * The hardened code sandbox (ADR-011). Runs a fixed command over a fixed set of files in a throwaway
 * container and returns its exit code and capped output. It never runs on the API host process itself
 * and is never given credentials.
 *
 *   isolation  gVisor (`--runtime=runsc`) is REQUIRED. Plain runc is accepted only when the caller passes
 *              allowRunc (local tests and demos with synthetic code), and the result says so.
 *   network    none (`--network none`)
 *   filesystem read-only root; the files are mounted read-only; /tmp is a small noexec tmpfs
 *   privileges every capability dropped, no-new-privileges, nobody:nogroup (65534), no host mounts beyond
 *              the read-only work dir, no Docker socket
 *   limits     memory (no swap), CPU, process count, wall-clock time (the container is killed), output
 *   image      pinned by digest
 */
import { execFile, spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** python:3.12-alpine, pinned by digest (2026-12-06). Changing it changes every result that depends on it. */
export const PYTHON_IMAGE =
  "python@sha256:c5ba3deef00c7758561a0f03c26f44f10589263d40e732b8748e0d1f38f6dd89";

export interface SandboxLimits {
  timeoutMs: number;
  memoryMb: number;
  cpus: number;
  pids: number;
  maxOutputBytes: number;
}

export const DEFAULT_LIMITS: SandboxLimits = {
  timeoutMs: 30_000,
  memoryMb: 256,
  cpus: 1,
  pids: 64,
  maxOutputBytes: 65_536,
};

export interface SandboxResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  runtime: "runsc" | "runc";
  image: string;
}

export class SandboxUnavailable extends Error {}

const run = (cmd: string, args: string[], timeoutMs = 15_000) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, encoding: "utf8" }, (err, out) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: out ?? "" }),
    );
  });

/** Which isolation runtime this host offers: gVisor if Docker has `runsc`. */
export async function detectRuntime(): Promise<"runsc" | "runc" | null> {
  const r = await run("docker", ["info", "--format", "{{json .Runtimes}}"]);
  if (r.code !== 0) return null;
  return /"runsc"/.test(r.out) ? "runsc" : "runc";
}

/** Rejects paths that would escape the work dir or that the profile did not expect. */
function safePath(p: string): string {
  if (
    !/^[A-Za-z0-9_][A-Za-z0-9_./-]{0,127}$/.test(p) ||
    p.split("/").some((s) => s === ".." || s === "")
  )
    throw new Error(`unsafe path ${JSON.stringify(p)}`);
  return p;
}

export async function runInSandbox(opts: {
  files: Record<string, string>;
  command: string[];
  image?: string;
  limits?: Partial<SandboxLimits>;
  allowRunc?: boolean;
}): Promise<SandboxResult> {
  const runtime = await detectRuntime();
  if (runtime === null) throw new SandboxUnavailable("Docker is not available");
  if (runtime === "runc" && !opts.allowRunc)
    throw new SandboxUnavailable(
      "gVisor (runsc) is required; plain runc only with allowRunc for local tests",
    );
  const limits = { ...DEFAULT_LIMITS, ...opts.limits };
  const image = opts.image ?? PYTHON_IMAGE;
  const dir = await mkdtemp(path.join(tmpdir(), "fedora-sandbox-"));
  const name = `fedora-sbx-${path
    .basename(dir)
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase()}`;
  try {
    for (const [p, content] of Object.entries(opts.files)) {
      const full = path.join(dir, safePath(p));
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, content, { mode: 0o444 });
    }
    // Readable by nobody:nogroup inside the container; nothing is writable.
    await chmod(dir, 0o755);
    const args = [
      "run",
      "--rm",
      "--name",
      name,
      "--runtime",
      runtime,
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--user",
      "65534:65534",
      "--pids-limit",
      String(limits.pids),
      "--memory",
      `${limits.memoryMb}m`,
      "--memory-swap",
      `${limits.memoryMb}m`,
      "--cpus",
      String(limits.cpus),
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,nodev,size=16m",
      "--mount",
      `type=bind,source=${dir},target=/work,readonly`,
      "--workdir",
      "/work",
      "--env",
      "PYTHONDONTWRITEBYTECODE=1",
      "--env",
      "HOME=/tmp",
      "--log-driver",
      "none",
      image,
      ...opts.command,
    ];
    return await new Promise<SandboxResult>((resolve) => {
      const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      let truncated = false;
      const take = (buf: Buffer, into: "out" | "err") => {
        const cur = into === "out" ? stdout : stderr;
        const room = limits.maxOutputBytes - cur.length;
        if (room <= 0) {
          truncated = true;
          return;
        }
        const s = buf.toString("utf8");
        if (s.length > room) truncated = true;
        if (into === "out") stdout += s.slice(0, room);
        else stderr += s.slice(0, room);
      };
      child.stdout.on("data", (b: Buffer) => take(b, "out"));
      child.stderr.on("data", (b: Buffer) => take(b, "err"));
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        void run("docker", ["kill", name]);
      }, limits.timeoutMs);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({
          exitCode: timedOut ? null : code,
          stdout,
          stderr,
          timedOut,
          truncated,
          runtime,
          image,
        });
      });
    });
  } finally {
    await run("docker", ["rm", "-f", name]);
    await rm(dir, { recursive: true, force: true });
  }
}
