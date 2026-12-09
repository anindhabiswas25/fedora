---
title: Human review
lede: For subjective work, a person you name signs the verdict.
---

# Human review

Some work, such as generated content, has no deterministic check. For these jobs the buyer names one or more **reviewers** when creating the mandate; one of them becomes the evaluator of record.

## How it works

1. Automated checks and, optionally, a model produce a **proposal** with reasons.
2. The assigned reviewer signs in with their wallet and reads the agreement, rubric, proposal and evidence. Only they can read it, and every read is audited.
3. They choose ACCEPT or REJECT with a reason and sign the exact verdict.
4. The keeper relays it to the escrow.

## Rules

- A REJECT or INCONCLUSIVE proposal cannot be turned into ACCEPT without the reviewer's own decision; it can be rejected or left to expire.
- A review is decided once.
- After `reviewDeadline` a decision is refused, and the job can be expired for a full refund.
