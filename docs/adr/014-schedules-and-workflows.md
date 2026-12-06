# ADR-014: scheduled procurement and bounded workflows

- Status: accepted for testnet (Step 11). Tested locally; not run on Aevum.
- Date: 2026-12-06
- Context: plan Step 11 (WF-01); PRD v2 §18.1–§18.3; exit tests W-01, W-02 and S-01.

## Problem

Recurring checks and multi-step work need durable state that survives restarts and duplicate events,
one budget across many jobs, and money movement that is never repeated blindly.

The platform holds no buyer key. Only the buyer's mandate agent wallet can fund a job.

## Decision

**The platform keeps the state and applies policy; the buyer's runner funds.**

### Schedules (`/v2/schedules`; `operations.monitor` and any other category)

- **Definition:** a schedule stores an intent, a cadence, a start and optional end, a run limit, a gross
  budget and a missed-run policy.
  - `interval` cadences are `everySeconds` from `startAt`.
  - `daily` cadences are `HH:MM` in an IANA time zone. A local time in the spring-forward gap moves
    forward; a repeated local time takes its first occurrence.
- **A tick** records every due slot in `schedule_runs` with `UNIQUE (schedule_id, planned_at)` (S-01),
  under a per-schedule advisory lock.
  - Each run's ceiling is reserved atomically with its row (`reserved + x <= max_total`,
    `runs_created < max_runs`).
  - Every PLANNED run without a quote is then quoted through `createQuoteV2`, the same code as
    `POST /v2/quotes`. So a crash between recording a slot and quoting it is completed once by the next
    tick.
  - `{{plannedAt}}` in the intent's input becomes the slot.
- **Missed runs:** `run-all` runs each missed slot within the budget. `latest-only` records the older slots
  as `SKIPPED` and runs only the newest one.
- **Limits:** an exhausted budget pauses the schedule (`BUDGET_EXHAUSTED`), the limit completes it
  (`MAX_RUNS_REACHED`), and a refused quote pauses it with the refusal code. The slot is recorded, never
  paid silently.
- **Mandates:** a schedule never extends one. Each run's quote checks the mandate again, on chain.

### Workflows (`/v2/workflows`, `/v2/workflow-runs`)

- **Definition:** an immutable workflow (by sha256) is a DAG of up to 10 steps. Each step has its own
  category, capability, input, optional review terms, ceiling, duration, dependencies and failure policy
  (`stop` or `retry-once`).
- **W-01, at definition:** these are refused before anything is stored:
  - a cycle, an unknown dependency or a self-dependency
  - a binding from a step that is not a dependency
  - more than 10 steps, depth above `maxDepth` (at most 5), or fan-out above 4
  - an invalid step intent
- **W-01, at run start:** the worst case (every ceiling, every allowed retry) must fit the parent budget, or
  the run is refused (`BUDGET_EXCEEDED`) with nothing quoted.
- **Advancing a run** (idempotent, under a per-run advisory lock):
  - Each finished step takes its state from its job.
  - The failure policy applies: retry once with a new quote, or stop and cancel the rest.
  - Each ready step reserves its ceiling atomically against the run budget and is quoted. Reservations are
    gross and are not refunded on failure, the same rule as the contracts' caps.
- **Typed artifacts:** a step's input can bind a **verified** evidence file of a dependency, from its
  accepted job only, at a dotted path. The reviewed converters are `text`, `json` and `csv-rows`. Nothing
  is shared memory, and no code runs.

### Funding (W-02)

`GET /v2/funding-requests` lists signed, unexpired quotes from schedules and workflows whose job does not
exist yet. The buyer's runner (`createOperationsRunner`, `packages/agent`) does this for each one:

1. **Reconciles first:** if the job exists (funding was reported, or the indexer found it on chain), it
   does nothing.
2. **Prepares** the funding call and checks it against the agreement.
3. **Funds** through the scoped signer and reports the transaction.

A signer failure after sending is recorded as `UNCERTAIN` and never retried blindly. The indexer then finds
the funding on chain, and the request disappears. The escrow is the final guard: a second `fundJob` for
the same jobId reverts (`JobExists`), so no payment is ever duplicated.

### New profiles

| Profile | Category | What it does |
| --- | --- | --- |
| `monitor-check-v1` | `operations.monitor` | Checks an approved target's approved check set inside the planned window. The evaluator re-probes every path through `@fedora/netguard`. A confirmed outage is a valid, accepted finding; a check not performed is rejected; a report the re-probe contradicts abstains. |
| `human-review-v1` | `content.generate` | Checks format, length, required sections, forbidden terms and declared rights. Review is required (ADR-012), and quality settles only on the reviewer's signature. |

## Alternatives not chosen

| Alternative | Why not |
| --- | --- |
| The platform funds scheduled runs | It would need the buyer's key or a delegated signer, which has no reviewed policy yet (PRD v2 §15). |
| A buyer-side scheduler with local state | A restart or a second runner would duplicate slots. The unique key belongs in the shared database. |
| Reserve the whole worst case when a run starts | That over-locks the budget. Per-step atomic reservation plus the start-time worst-case check gives the same guarantee. |

## Consequences and limits

- **`operations.workflow` stays `planned` in the catalog.** A workflow is not a provider-sold service: each
  paid step is a job in its own category. The engine is a platform feature under `/v2`.
- **The runner and the tick calls are pull-based.** A deployment runs them on a timer. A cron-driven
  platform worker is not built.
- **Workflow steps are read-only or draft work.** External side-effect connectors (e.g. CRM writes) are not
  built.
- **Gross accounting:** an expired or rejected step's reservation stays consumed. An accepted earlier step
  is not refunded when a later step fails (PRD v2 §18.2).
