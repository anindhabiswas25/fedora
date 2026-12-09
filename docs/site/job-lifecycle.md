---
title: Job lifecycle
lede: The states a job passes through in JobEscrow.
---

# Job lifecycle

```
NONE ──fundJob──▶ FUNDED ──submit──▶ SUBMITTED ──settle──▶ COMPLETED | REJECTED
                    │                    │
                    └──expire (after deliveryDeadline)    └──expire (after reviewDeadline)
                                   ▼                                  ▼
                                EXPIRED                            EXPIRED
```

| Transition | Who | Condition |
| --- | --- | --- |
| `createFunded` | The vault, via `fundJob` | Registered vault, valid deadlines, exact amount received |
| `submit` | The provider | Before `deliveryDeadline`, non-zero evidence hash |
| `settle` | Anyone relaying the verdict | Before `reviewDeadline`, signed by the job's evaluator, matching evidence |
| `expire` | Anyone | Deadline passed in FUNDED or SUBMITTED |
| `claim` | Anyone, for a beneficiary | A non-zero credit |

## Off-chain states

The API adds states around the chain ones, such as quoted, awaiting funding, dispatched and leased. They are projections; the chain decides funding and payment.
