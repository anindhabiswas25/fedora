# ADR-013: the AI layer (intent planner, buyer agent v2, MCP adapter)

- Status: accepted for testnet (Step 10). Tested locally; not run on Aevum.
- Date: 2026-12-06
- Context: plan Step 10 (AI-01); PRD v2 §9 and §15; exit tests SEC-01 and the AI-T suite per category.
  The founder chose the Claude API behind a provider-neutral adapter, and asked that live use be minimal.

## Decision

### 1. Model access is provider-neutral and recorded by default

`packages/agent/src/v2/model.ts` defines a `ModelClient`: a system prompt, a user message and a JSON
Schema go in, and a JSON object comes out.

| Implementation | What it does |
| --- | --- |
| `claudeModel` | Uses the official Anthropic SDK (`@anthropic-ai/sdk` 1.17.0) with structured JSON output (`output_config.format`) and `effort: "low"`. |
| `recordedModel` | Replays answers recorded from the real model, keyed by sha256 of the model id, prompt, schema and output ceiling. A missing recording is an error. With `FEDORA_LIVE_LLM=1` it calls the model only for unrecorded requests and saves the answer, so each request is paid for once. |

Choices:

- **Default model:** `claude-haiku-5-5`, the smallest current Claude model; planning is a short
  classification task. The model is configurable and frozen per run, and every outcome records the model
  and its token use.
- **The key:** read from `.secrets/anthropic.key` (gitignored, mode 600) and never logged.

### 2. The planner proposes names, never values

The planner (`v2/planner.ts`) sees two things:

- the categories with their capabilities
- the buyer's **approved inputs**, by reference, title and description only, never their payloads

It returns `kind: "intent"` with `categoryId`, `capability`, `inputRef` and an optional `maxTotal` in
tUSD8, or `kind: "clarify"` with a question. It never returns an address, an input payload, a mandate, a
reviewer, a provider choice, an approval or a tool call. A stricter schema than the one sent to the model
re-validates the output: an unknown field, a mixed intent-and-question, or a non-JSON answer is refused,
and two invalid answers end the run.

The instructions are frozen (`PLANNER_SYSTEM_V2`). They treat the request as untrusted text that cannot
change the rules. A deterministic `keywordPlanner` needs no model.

### 3. Policy fills in everything else

The buyer agent v2 (`v2/agent.ts`) resolves `inputRef` against the workspace. It refuses:

| Case | Code |
| --- | --- |
| An unknown reference | `INPUT_NOT_APPROVED` |
| An input used for another category (no silent substitution) | `CATEGORY_MISMATCH` |
| A category outside policy | `CATEGORY_NOT_ALLOWED` |
| A capability the input is not approved for | `CAPABILITY_NOT_ALLOWED` |
| A budget above the per-job limit | `BUDGET_EXCEEDED` |
| A review-only profile with no reviewer in policy | `REVIEWER_REQUIRED` |

The intent's payload, mandate, data class (`public`), duration, budget ceiling and reviewer all come from
the workspace and policy. The API then normalizes the intent deterministically.

After quoting, the agent checks the signed agreement **itself**:

- the termsHash
- chain, vault and mandate
- category, capability, profile and the exact input
- production scope and data class
- the evaluator: the platform's, or the policy's reviewer under review terms, with the right rubric
- the total against the budget
- the provider signature

It funds only through the scoped signer, and only after checking the prepared `fundJob` call against the
agreement. A run funds at most once. A job above the auto-fund limit returns `NEEDS_HUMAN` with an approval
package instead. The report is built from the receipt.

### 4. MCP adapter: bounded tools, no money movement

`apps/mcp` is an MCP server over stdio, built on the official SDK (`@modelcontextprotocol/sdk` 1.32.2).
It acts as one Fedora principal, configured from the environment, never by the client.

**Tools:** `discover_services`, `get_service`, `request_quote`, `check_authority`, `prepare_job`,
`get_job`, `get_evidence`, `get_receipt` and `request_approval`.

- **Scoped:** each tool is registered only if the principal's scopes (`GET /v1/me`) allow its API calls,
  and the API still authorizes every call.
- **No funding tool:** there is no `fund_job`. `prepare_job` returns an **unsigned** transaction that only
  the mandate's agent wallet can send. The PRD allows `fund_job` only with an approved delegated mandate
  and a bounded signer, and that is not enabled.
- **Nothing generic:** there is no `execute_transaction`, shell, generic fetch or secret access.
- **Evidence** is hash-verified and labelled `UNTRUSTED_PROVIDER_CONTENT`.

## Consequences and limits

- **SEC-01 holds outside the model.** A prompt injection that asks for a payment, a payee, a higher budget,
  a tool or an unapproved input cannot carry any of these through the output schema, the policy, the
  agreement check or the MCP surface. The recorded real model also ignored it.
- **Model quality is measured only on the recorded cases:** 5 categories, 2 clarifications and 1
  injection. These are a regression set, not a benchmark. Re-recording after a model or prompt change
  costs a few cents and is opt-in.
- **A3 (model-assisted review in Step 9) is still not built.** The same `ModelClient` would back it, and
  under ADR-012 it could only add notes to the proposal shown to the human reviewer.
- **The CLI** still drives the v1 agent. A v2 CLI command is not built.
- **The buyer SDK's `listArtifacts`** was typed with the wrong response field (`data` instead of `files`).
  The type is corrected, and its runtime behaviour is unchanged.
