# ADR-011: sealed evaluation inputs and the code sandbox

- Status: accepted. gVisor is installed on the development host (`runsc release-20261130.0`) and the
  sandbox runs under it. `software.code` stays **not hireable** until the review in
  `docs/security-review/software-code-sandbox.md` is signed off for the deployment host.
- Date: 2026-12-06
- Context: plan Step 8 (`software.browser`, `software.code`, `ai.assessment`); PRD v2 §15 (execution
  models) and §16.2–16.4; `AGENTS.md` ("no arbitrary code execution").

## 1. Sealed evaluation inputs

**Problem.** Some checks only work if the provider cannot see them in advance:

- hidden acceptance tests for a code repair (Q-03)
- hidden tasks in an agent assessment

The agreement is shown to the provider (the lease returns it), so these checks cannot live in it.

**Decision.** Add a generic, category-neutral store:

| Where | What happens |
| --- | --- |
| `POST /v2/sealed-inputs` | The buyer stores content (JSON or text, at most 256 KiB) and gets its `sha256`. Stored content is immutable and append-only (migration 0006). |
| Agreement | A profile's input lists the hashes in `input.sealed`. `termsHash` commits to them; the provider sees only hashes. |
| Quote | Every listed hash must already be stored by the buyer's organization (`VALIDATION_FAILED` otherwise). |
| Evaluator | Each v2 evaluation gets `environment.sealed.get(sha256)`. It returns content only for hashes in **that** agreement's `input.sealed`, from **that** job's buyer; anything else reads as absent. Plugins re-hash what they receive. |

Not chosen:

- **Encrypting hidden content inside the agreement.** The provider would hold the ciphertext forever, and
  key management would enter the money path.
- **Storing tests per category.** That would put category fields into the core.

## 2. The code sandbox

**Problem.** `software.code` must run tests on a patch written by a provider, which is untrusted code.
The other two Step 8 categories need no code sandbox:

- **`software.browser`:** the evaluator runs a browser on reviewed scenario steps against the buyer's
  approved target.
- **`ai.assessment`:** the evaluator sends tasks to the candidate agent's endpoint.

**Decision.** `packages/sandbox` runs one fixed command over a fixed set of files in a throwaway container:

| Property | Setting |
| --- | --- |
| Isolation runtime | **gVisor (`runsc`) required.** Plain `runc` only with an explicit `allowRunc` flag, for local tests and demos on synthetic code. The result records which runtime was used. |
| Network | none |
| Filesystem | read-only root; the files mounted read-only; `/tmp` a 16 MiB `noexec` tmpfs |
| Privileges | user `65534:65534`; all capabilities dropped; `no-new-privileges`; no host mounts besides the work dir; no Docker socket in the container |
| Limits | memory 256 MiB with no swap, 1 CPU, 64 processes, wall-clock timeout (container killed), output capped at 64 KiB |
| Image | pinned by digest (`python:3.12-alpine@sha256:c5ba3dee…`) |
| Inputs | file paths validated; no `..`, no absolute paths |

`packages/sandbox/test/sandbox.test.ts` checks these properties against a real container: it runs as
`nobody`, the network is blocked, every write is denied, the effective capabilities are zero, runaway code
is killed at the limit with output capped, and escaping paths are refused.

**Why gVisor.** It is free and open source (Apache-2.0). It needs no hardware virtualization, and it gives
the sandboxed code its own user-space kernel instead of the host's. Firecracker and Kata are stronger, but
they need `/dev/kvm`, which this host lacks. Hosted sandboxes would send customer code to a third party.

**Install gVisor** (by the operator, with sudo; Debian or Ubuntu):

```bash
curl -fsSL https://gvisor.dev/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" \
  | sudo tee /etc/apt/sources.list.d/gvisor.list
sudo apt-get update && sudo apt-get install -y runsc
sudo runsc install          # adds the runsc runtime to /etc/docker/daemon.json
sudo systemctl restart docker
docker run --rm --runtime=runsc hello-world    # check
```

After installation `detectRuntime()` returns `runsc`, and the sandbox uses it with no code change.

## 3. Consequences

- **`software.code` is `implemented`, never hireable,** until both hold:
  1. gVisor is installed on the evaluator host.
  2. A security review has approved this ADR's settings on that host.

  The evaluator refuses to run it on plain `runc` unless the deployment explicitly sets
  `SANDBOX_ALLOW_RUNC=1`, which local tests do and production must not.
- **The evaluator host needs Docker access to start sandboxes.** It never passes the Docker socket or any
  credential into a sandbox. A dedicated runner host is the production shape.
- **Sealed inputs are a new generic capability.** They change no money type, contract or v1 behaviour.
