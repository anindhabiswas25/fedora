# Website claims checked against the system (2026-12-10)

**Testnet only (QDay Aevum, chain 44005).** Every factual claim on the public pages (`/`, `/how-it-works`,
`/developers`, `/enterprise`, `/marketplace`, `/status`, `/help`, `/docs`) was checked against one of:

- the chain itself;
- the live Aevum database;
- the source code;
- this repository's evidence reports.

Checked at block 5,323,732.

## Verified true

| Claim on the site | How it was checked | Result |
|---|---|---|
| "No proxy, no admin", "no admin key, no sweep, no proxy" | On-chain bytecode of JobEscrow, VaultFactory and a vault; non-view ABI functions | No EIP-1967 implementation slot, no `DELEGATECALL` or `SELFDESTRUCT` opcode. Escrow functions are `createFunded`, `submit`, `settle`, `expire` and `claim`. The one setup call, `bindFactory`, is deployer-only and one-shot, and was spent at deployment. Vault `onlyOwner` is the buyer's own wallet. |
| Deployed contracts are the reviewed ones | keccak256 of on-chain code vs `contracts/deployments/44005/deployment.json`; Blockscout API | Both runtime hashes are in the signed manifest; both contracts are verified on the explorer (solc 0.8.37). |
| Rejection refunds all but the evaluator fee; a missed deadline refunds everything; anyone can trigger it | `JobEscrow.sol` `settle` and `expire`; receipts | REJECT: evaluator fee, with worker and platform fees going back to the vault (0.175 of 0.2). `expire` is permissionless after the deadline and refunds 100%. |
| "Every claim was paid" | `totalLiabilities` and the escrow's tUSD8 balance | Both 0. |
| 8 categories have settled real jobs on Aevum; jobs per category | Live `jobs` and `quotes` tables | All 8 categories have settled jobs. After the snapshot refresh (below), every count matches. |
| Category status labels | Live `categories` table vs the site snapshot | Registry statuses match the snapshot for all 13 categories. Three local labels come from local evidence, not the registry, and are honest: software.browser (Step 8), ai.assessment (Step 8) and enterprise.private (Step 14) show "Tested locally". |
| Audit export reconciles | `audit-export` against live Aevum (read-only) | Exit 0: 24 jobs, 80 transfers, **0 discrepancies**. Saved as `aevum-audit-export-2026-12-10.json`. |
| "An LLM never signs a verdict" / "a model never decides payment" | Import graph | LLM access exists only in `packages/agent` (the buyer-side planner). The evaluator (`apps/evaluator/src/signer.ts`) and the API never import it; only two integration tests do. |
| "Published versions never change" | Database triggers, tried on the live database inside rolled-back transactions | Changing a published version's price or payout, or deleting it, is refused: "service version … is immutable". |
| Append-only audit log | Same method | UPDATE and DELETE are refused: "audit_events is append-only". |
| Nine roles with separation of duties | `memberships_role_check` (migration 0009) | Exactly 9 roles. |
| Evaluators and reviewers are conflict-checked | `evaluatorConflicts` and `reviewerConflicts` in `v2-jobs.ts`, run when quoting and when preparing a mandate | Present. |
| Tenant policy, private catalogs, audit log, evidence exports, leases | `docs/openapi.yaml` (drift-checked against the API by `pnpm check`) | All the named routes exist. |
| Packages named on `/developers` | `package.json` names | `@fedora/plugin-sdk`, `@fedora/provider-sdk`, `@fedora/buyer-sdk`, `@fedora/mcp` and `fedora_provider` exist. OpenTelemetry is in `packages/telemetry`. |
| Mandate caps on How it works (0.20 per job, 0.40 total) | Live `mandates` rows for data.transform | 200000 per job, 400000 total base units. |
| Engine health | Containers, logs and indexer cursor | All services up, no errors in 2 h. The indexer is 4 blocks behind the head (3 confirmations). |

## Wrong or out of date; fixed

| Claim | Problem | Fix |
|---|---|---|
| Reviewers card: `fedora review sign --verdict accept` | The CLI has no `review` command. Reviewers sign in the web app or through `POST /v2/reviews/:id/decision`. | The card now shows the API route. |
| Evaluators card: "Independent, conflict-checked" | The automated evaluator is operated by Fedora; receipts disclose this as a trust assumption. | "Agreed up front, conflict-checked". |
| "Each tested category settled accepted and rejected jobs" | software.api has an accepted and an expired job, but no rejected one. | "settled real jobs…, accepted and refused". |
| Job counts (marketplace, home chart) | The snapshot dated from 6 Dec; compute.batch now has 5 jobs (4 accepted, 1 rejected), not 2. | Snapshot regenerated with `scripts/catalog-snapshot.sql`; `pnpm catalog:web` and `catalog:generate` re-run. The home chart now reads the catalog instead of hard-coded numbers. |
| Home audit card: block 5,062,324, 21 jobs, 68 transfers | True at that block, out of date now | Block 5,323,732: 24 jobs, 80 transfers. |

## Not verified

- **FAQ "How do I get test tokens? From the QDay faucet".** The deployment notes say the faucet needs mainnet
  ETH, and whether it hands out tUSD8 was not confirmed.
- **The white paper PDF** (`/how-it-works`) was not reviewed.

## Commands run

The on-chain reads used viem against `https://rpc-test.qday.info`. The rest:

- `psql` reads on the Aevum database, plus rolled-back write attempts;
- `audit-export` (exit 0);
- `vitest run packages/catalog` (9 passed);
- `tsc --noEmit` for `landing/`;
- `next build`;
- Blockscout `/api/v2/smart-contracts/{address}`.
