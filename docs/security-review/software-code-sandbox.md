# Security review: the `software.code` sandbox (ADR-011)

**Purpose.** `software.code` (profile `code-test-v1`) runs code written by providers: patches, under the
buyer's tests. ADR-011 keeps it **not hireable** until this review is signed off for a specific host.

**Status: evidence collected; awaiting sign-off.** Nothing in this document makes `software.code`
hireable. After sign-off, a catalog operator moves it through the API with this document as evidence.

## 1. Host under review

| Item | Value (checked 2026-12-06) |
| --- | --- |
| OS / kernel | Ubuntu 24.04.5 LTS, kernel `7.0.0-44-generic`, amd64 |
| Docker | 29.5.2, rootful, cgroup v2, AppArmor and seccomp enabled |
| gVisor | `runsc release-20261130.0`, registered as Docker runtime `runsc` in `/etc/docker/daemon.json` (the default runtime stays `runc`) |
| Sandbox image | `python@sha256:c5ba3deef00c7758561a0f03c26f44f10589263d40e732b8748e0d1f38f6dd89` (python 3.12-alpine) |

## 2. Controls, and the evidence for each

All rows were verified on this host, under gVisor, by `packages/sandbox/test/sandbox.test.ts`,
`categories/software-code/test/recordings.test.ts` and the Step 8 end-to-end test.

| # | Control | How it is enforced | Evidence |
| --- | --- | --- | --- |
| 1 | Separate kernel | `--runtime runsc` (gVisor); refused without it unless a local-test flag is set | Inside the sandbox the kernel is `4.19.0-gvisor`, while the host runs `7.0.0-44-generic`. `detectRuntime()` returns `runsc`. Code jobs in the e2e test report `runtime: "runsc"`. |
| 2 | No network | `--network none` | Probe: connecting to 1.1.1.1 is blocked. |
| 3 | No writes | read-only root; work files mounted read-only; `/tmp` is a 16 MiB `noexec` tmpfs | Probe: writes to `/work`, `/etc` and `/` are denied. Writing 64 MiB to `/tmp` is blocked. |
| 4 | No privileges | `--user 65534:65534`, `--cap-drop ALL`, `no-new-privileges` | Probe: uid is 65534, and `CapEff` is all zeros. |
| 5 | Memory | 256 MiB, no swap | A memory bomb does not exit cleanly; it is stopped by the limit. |
| 6 | Processes | `--pids-limit 64` | A fork bomb ends the whole sandbox in under a second (gVisor counts its own threads), well before the timeout. |
| 7 | Time | wall-clock timeout, container killed | A busy loop is killed at the limit (`timedOut: true`). |
| 8 | Output | capped at 64 KiB | 200 KB of output is truncated to the cap. |
| 9 | Paths | file names validated (`..` and absolute paths refused) | `../evil.py` is refused. |
| 10 | No grading inside the sandbox | tests are data; one container per case; expected values never enter; the evaluator compares outside | Hostile gold case: it tries the network, rewrites the call stub and prints a fake result line, and is still `REPAIR_FAILED`. |
| 11 | No credentials | the sandbox gets only the repository files and the call stub; no Docker socket, no keys, no environment secrets | Command line reviewed in `packages/sandbox/src/index.ts`: two env vars only (`PYTHONDONTWRITEBYTECODE`, `HOME=/tmp`). |
| 12 | Hidden tests stay hidden | sealed inputs (ADR-011 §1) | e2e: the provider's agreement never contains the hidden cases. |
| 13 | Fail closed | no gVisor → `SANDBOX_UNAVAILABLE`, never a silent fallback; the runc opt-in is refused on chain 44005 | `apps/evaluator/src/cli/worker.ts` and the `code-test-v1` gold case `no-sandbox`. |
| 14 | Deterministic replay | each case runs twice; differing results → INCONCLUSIVE | `verify.ts` (`NONDETERMINISTIC`). |

## 3. Known residual risks (for the reviewer to accept or reject)

1. **gVisor is not a hardware virtual machine.** A gVisor escape bug would reach the host.
   Firecracker or Kata on a KVM host is stronger. This host has no `/dev/kvm`.
2. **The evaluator host runs Docker as root and can start containers.** The sandbox itself never gets
   the Docker socket. The production shape is a **dedicated runner host** with no other secrets, not the
   machine that also holds the evaluator's signing key, as this one does today.
3. **The image is trusted at its pinned digest.** It is not rebuilt from source. Patch updates need a
   new digest, which also changes code-test results.
4. **There is no egress at all.** That is safe, but it also means no dependency installation. Builds with
   dependencies would need a restricted package mirror (PRD §15) and a new review.
5. **Wall-clock limits under load.** A slow host can time out a legitimate run. Such runs abstain
   (INCONCLUSIVE); they are never rejected.
6. **The live Aevum evaluator container has no Docker access,** so code jobs there would abstain until
   a runner host exists.

## 4. Sign-off (to be completed by the reviewer, not by the implementer)

- [ ] I reviewed `docs/adr/011-sealed-inputs-and-code-sandbox.md` and `packages/sandbox/src/index.ts`.
- [ ] I re-ran `npx vitest run packages/sandbox categories/software-code` on the deployment host, and it
      reported `runtime: runsc`.
- [ ] I accept the residual risks in §3 for **synthetic and buyer-owned test code on testnet**, or I
      listed the conditions below.
- [ ] Deployment host: ______  Reviewer: ______  Date: ______  Conditions: ______

After sign-off, the operator command, which moves the profile and category one evidenced step each:

```bash
# POST /v2/profiles/code-test-v1/versions/1.0.0/status  {"status":"tested_local","evidence":"docs/security-review/software-code-sandbox.md (signed …)"}
# POST /v2/categories/software.code/status              {"status":"tested_local","evidence":"…"}
```
