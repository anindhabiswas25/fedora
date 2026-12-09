---
title: DisputeEscrow
lede: Jobs where a verdict can be challenged before money moves.
---

# DisputeEscrow

For buyers who want a second look, `DisputeEscrow` adds a **challenge window** to the same job flow. It is opt-in: a buyer uses a vault created by the dispute-v1 `VaultFactory`.

| State | Reached by |
| --- | --- |
| DECIDED | The evaluator's verdict is recorded as a proposal; nothing is paid |
| DISPUTED | The party the proposal goes against disputes once, inside the window |
| COMPLETED / REJECTED | `finalize` after an undisputed window, or the arbitrator's signed resolution |

## Who can dispute

The vault owner disputes an ACCEPT; the provider disputes a REJECT. The mandate agent cannot dispute.

## The arbitrator

A fixed address of the deployment that cannot be the platform or any party to the job. It signs a `Resolution` with the same fields as a verdict and can only choose ACCEPT or REJECT on the committed evidence. If it does not decide in time, the evaluator's verdict stands.

## Aevum

`0x6a26c33358a3682f91d9a7fe2426a2847fd9bbf3`, with a 900 s challenge window and an 1,800 s resolution window for testing. Unaudited.
