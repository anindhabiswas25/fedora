# Test report (Step 8, launch)

Every suite, what it proves, and the result of the last full run (2026-12-05, branch `step-8-launch`).
The suites run on Anvil (chain 31337) with `--hardfork shanghai`, the EVM target Aevum accepts. The
deployment, smoke jobs and the full demo also ran on QDay Aevum itself: `docs/aevum-deployment.md`.

| Suite | Command | Result |
| --- | --- | --- |
| Lint and format | `pnpm lint` | clean (warnings only: pre-existing non-null assertions) |
| Types | `pnpm typecheck` | clean |
| Unit tests (TypeScript) | `pnpm test` | **190 passed**, 17 files |
| Contract tests (unit, fuzz 1,000 runs, invariants, golden vectors) | `pnpm contracts:test` | **78 passed**, 7 suites |
| Drift checks: typed-data vectors, ABIs, OpenAPI | `pnpm vectors:check`, `abi:check`, `openapi:check` | up to date |
| Aevum opcode check (no TSTORE, MCOPY, BLOBHASH) | `pnpm contracts:opcodes` | clean |
| Integration (Postgres, Redis, Anvil, the real services) | `pnpm test:integration` | **68 passed**, 7 files |
| Devnet demo (Docker Compose, every service in its own container) | `docker compose run --rm --use-aliases demo` | see below |
| Live run on QDay Aevum (real tUSD8, real chain time) | `docker compose -f compose.aevum.yaml --profile live run --rm --use-aliases live` | passed, 535 s (`docs/aevum-deployment.md`) |

`pnpm check` runs everything except the integration suite and the demo, which need Docker.

## Unit tests (190)

| File | Tests | What it proves |
| --- | ---: | --- |
| `packages/agent/test/guardrails.test.ts` | 47 | AI-T01–06: the planner proposes, policy decides; prompt injection, unapproved targets, budgets, forbidden tools and tampered quotes are refused with reasons |
| `packages/netguard/test/netguard.test.ts` | 41 | SSRF guard: private, metadata and rebinding addresses, redirects, size and time caps |
| `packages/profiles/test/profiles.test.ts` | 17 | `api-replay-v1` suites, scope rules, evidence bundle |
| `apps/signer/test/policy.test.ts` | 11 | the scoped signer funds only the exact checked job and terms, within its own ceiling |
| `packages/policy/test/policy.test.ts` | 11 | eligibility, deterministic ranking, the off-chain mirror of the vault ALLOW rule |
| `packages/provider-sdk-ts/test/quotes.test.ts` | 7 | the SDK signs only its own terms, built from the agreement, never the API's typed data |
| `packages/provider-sdk-ts/test/trials.test.ts` | 4 | qualification trials: delivered inline with a valid Delivery signature without touching the chain; wrong provider, chain, escrow or terms hash refused before running |
| `packages/test-fixtures/test/{schemas,vectors}.test.ts` | 14 | frozen JSON Schemas and golden vectors shared with Solidity |
| `packages/domain/test/*.test.ts` | 16 | RFC 8785 canonical JSON, bigint money, state machines, ids, error codes |
| `apps/evaluator/test/evaluator.test.ts` | 6 | verdict checks and passport signing |
| others (buyer SDK, fixture, reference worker, ABI) | 16 | |

## Integration tests (68)

| File | Tests | What it proves |
| --- | ---: | --- |
| `apps/api/test-integration/control-plane.test.ts` | 20 | identity, registry (a repeated provider registration names the existing one), targets, mandates, quotes; tenant isolation (cross-tenant reads are 404 and audited) |
| `apps/orchestrator/test-integration/e2e.test.ts` | 14 | the funded job loop: index, dispatch, deliver, evaluate, settle, claim; reorg rollback |
| `apps/orchestrator/test-integration/hardening.test.ts` | 12 | T-SEC01–04, 06 and T-OP02–04, the §25 edge cases |
| `apps/cli/test-integration/demo.test.ts` | 10 | the demo flow from the CLI: register, worker credentials, **real qualification on the provider's own worker**, `org` / `target` / `mandate` (a tampered agent and a duplicated deposit are both refused and nothing is signed), quote, fund through the scoped signer, receipt, the agent with human approval, readable denials, permissionless `expire --claim` |
| `apps/evaluator/test-integration/settlement.test.ts` | 7 | on-chain verdicts: ACCEPT, REJECT, INCONCLUSIVE never on chain |
| `apps/evaluator/test-integration/qualify.test.ts` | 4 | first-party measured in-process; **a third-party version measured on its own worker through trials; a worker that fabricates "all passed" is recorded FAILED** (0 of its known defects detected); the trial routes refuse a wrong subject, other tenants, forged signatures, mismatched files and a second delivery |
| `apps/orchestrator/test-integration/chaos.test.ts` | 1 | T-OP01: services killed mid-flight, every job settles exactly once |

## Devnet demo

The release check for the launch: `docker compose up -d --wait` from nothing, then the demo, with every
process in its own container (API, indexer, orchestrator and keeper, evaluator, qualification runner,
staging fixture, Anvil) and the provider worker and scoped signer started by the demo itself.

Last run, from `docker compose down -v`: the stack was up and healthy in **94 s** (image already built)
and the demo completed in **150 s**, exit 0:

| Step | Observed |
| --- | --- |
| 1 Register | wallet sign-in, endpoint proof through `DEV_PROVIDER_ROUTES`, signed manifest; worker principal with job and quote scopes only |
| 2 Qualify | on the provider's own worker, through trials: valid deliveries 7/7, known defects 13/13 reported, 0 false reports, correct refusals 4/4, repeated cases 5/5; passport signed by the assessor key; ACTIVE |
| 3 Owner | organization, approved target (revision read from the target), vault + deposit + mandate + `setAllowed`: 5 transactions, each checked by the CLI before signing; mandate ACTIVE |
| 4–5 Hire | quote signed by the worker for its registered terms only; funded through the scoped signer; evidence submitted on chain; evaluator replay ACCEPT, subject outcome DEFECT_FOUND; provider 1.6, evaluator 0.25, platform 0.15 tUSD8 claims all paid |
| 6 Refusals | agent: `BUDGET_EXCEEDED` (asked 50, may commit 2 per job), nothing funded; agent key calling `withdrawAvailable` on the vault: reverted `NotOwner()` |
| 7 Timeout | quote signed, worker stopped, job funded; `expire` before the deadline refused ("not yet", chain time); after the deadline the full 2 tUSD8 refund was paid to the vault (the keeper expired it first; `expire --claim` paid the claim) |

Defects found and fixed by this run before it passed: the artifact volume was not writable by the
unprivileged service user (uploads failed with `EACCES`, jobs expired into refunds: the safe failure);
the manifest writer needed a git checkout; a delivery window equal to the quote lifetime was rightly
refused by the API's configuration check; solc is now fetched once and checked against its published
SHA-256 instead of being downloaded by forge at build time.

## What is not tested here

- Aevum under load or over days: the live run is one pass; L1 finality (~75 min) is recorded, not waited for.
- An independent audit or penetration test (none has been done).
- Load: no throughput or concurrency targets were measured.
