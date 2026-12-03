# ADR-005: Finality, confirmations and Aevum network constraints

- **Status:** Accepted for P0; revisit before P1 or whenever the measurements change
- **Owner:** Blockchain lead
- **PRD:** §11, §13, §23, §28

## Measurements (live RPC, 2026-12-03; see `docs/chain-preflight-report.md`)

| Property            | Observed                                                             | Consequence                                                         |
| ------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Client              | `cdk-erigon` (Polygon CDK, validium)                                 | Trusted sequencer; L1 verification is batched                       |
| Block time          | ~1 s                                                                 | Chain latency is negligible relative to the 300/600 s job deadlines |
| `finalized` tag lag | ~4,500–5,350 blocks (~75–90 min)                                     | Waiting for L1 finality is incompatible with P0 deadlines           |
| `eth_getLogs` range | max 1,000 blocks                                                     | Indexer must page in ≤1,000-block windows                           |
| Opcodes             | PUSH0 works; TSTORE, MCOPY, BLOBHASH rejected                        | Compile with `evm_version = "shanghai"`                             |
| tUSD8               | ZeppelinOS AdminUpgradeabilityProxy (impl `0xd6be…7597`), 6 decimals | Token behavior can change by admin action                           |
| Gas                 | baseFee ≈ 7 wei, `eth_gasPrice` 1 gwei; ERC-20 transfer ≈ 45k gas    | Gas is cheap, but providers still need tQDAY                        |

## Decision

1. **Dispatch on sequencer confirmations.** The indexer treats an event as actionable at `CONFIRMATIONS` blocks behind the sequencer head (default **3**, about 3 s). It stores each event's block hash and re-checks it before acting.
2. **Record finality separately.** Every `chain_events` row has a `finality` field (`latest` → `safe` → `finalized`) that a background reconciler updates. The financial audit reports unfinalized events as such and never as final.
3. **Reorg handling stays mandatory** (T-OP02): overlapping scan windows, block-hash comparison, orphan rollback, and dispatch halts if the funding event disappears.
4. **Paging:** the log scanner uses windows of 1,000 blocks or fewer, overlapped by `CONFIRMATIONS`.
5. **Token watch:** the indexer monitors tUSD8's implementation slot (`0x7050c9…f8c3`). If it changes, **new funding pauses** until the change is reviewed. Existing jobs follow their terms.
6. **EVM target:** `shanghai`, enforced by `scripts/check-evm-opcodes.py` in CI.
7. **Deadlines:** block timestamps (set by the sequencer) are authoritative for `deliveryDeadline` and `reviewDeadline`. The P0 quote TTL (120 s) and job windows (300/600 s) need no adjustment for chain latency.

## Residual risk

Before L1 verification, P0 relies on the QDay sequencer not reorganizing or censoring. This is acceptable for testnet funds with no value. It must be revisited with QDay before real-value deployment.
