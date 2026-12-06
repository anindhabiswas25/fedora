# ADR-010: Horizontal expansion on a frozen financial kernel

- **Status:** Accepted (Step 1 of `docs/PLAN-v2-platform.md`); detailed schemas land in Step 2
- **Owner:** backend, blockchain, AI / evaluation
- **PRD:** v2 §0, §4, §7, §8, §10, §14.1, §21, §22, §26; v1 §08, §12, ADR-001, ADR-003
- **Numbering:** PRD v2 §26 names this file `009-horizontal-expansion.md`; ADR-009 was already taken by
  qualification trials, so this is ADR-010.

## Context

F0 is a working vertical slice for one service type, `api-replay-v1` (`docs/release-evidence/F0-baseline.md`).
PRD v2 makes Fedora a horizontal marketplace: many categories, each with its own input/output contract and
evaluation profile, sharing one commercial pipeline. The inventory in the F0 baseline shows the coupling:

- **Already category-neutral:** `contracts/src` (0 references), `packages/qday`, `apps/indexer`,
  `apps/orchestrator`. The on-chain `Quote`, `Verdict` and `Delivery` structs commit to opaque hashes
  (`serviceVersionHash`, `termsHash`, `evidenceHash`, `reasonHash`) and never to API-testing fields.
- **Coupled:** the v1 agreement (`targetRef`, `testSuiteHash`, `revision`, `scope.allowedActions =
  approved_test`), the v1 quote request (`targetRef`, `suiteId`), the enums in `common.schema.json`
  (`evaluationProfile`, `capability`), the `targets` table (`suites`), and the modules that read them:
  `apps/api` registry/targets/quotes, `apps/evaluator`, `apps/cli`, `packages/agent`, the SDKs.
- **Legitimately API-specific:** `packages/profiles` (the `api-replay-v1` suite, runner and evidence),
  `providers/reference-api`, `fixtures/staging-app`.

Funded v1 jobs exist on Aevum, and the deployed ABIs are verified. Nothing may break them.

## Decision

1. **The financial kernel is frozen.** `FedoraVault`, `VaultFactory`, `JobEscrow`, the EIP-712 domain and
   the `Quote`/`Verdict`/`Delivery` types do not change. A category plugs in only through the four opaque
   hashes. `test/compat-v1.test.ts` locks the v1 schemas, type hashes, ABIs (checked against the Aevum
   deployment manifest), golden vectors and `/v1` routes. A new financial mode (disputes, leases,
   multi-evaluator) is a separately deployed contract version with its own ADR (PRD v2 §14.2).
2. **v2 documents sit beside v1, never inside it.** v1 JSON Schemas are not edited (not even their enums).
   v2 schemas live in `packages/schemas/json/v2/` with `schemaVersion: "2.0"` and keep the `type`
   discriminators of ADR-003, so a v1 and a v2 document can never hash to the same bytes and a v1
   validator rejects every v2 document. The commitment rules are unchanged:
   `serviceVersionHash = keccak256(UTF8(JCS(manifest)))`, `termsHash = keccak256(UTF8(JCS(agreement)))`,
   `evidenceHash = keccak256(UTF8(JCS(evidence manifest)))`.
3. **Generic entities** (PRD v2 §7): `Category` (namespaced id such as `data.transform`), `Capability`
   (such as `csv.normalize`), `ProfileVersion` (immutable; identified by id, semver and a content hash),
   `ServiceVersion` v2 (manifest names a category, capabilities and one or more profile ids), `Intent`,
   `Agreement` v2, `Evidence` v2 and `Verdict` v2. Category-specific content is an opaque, schema-validated
   payload (`input`, `acceptance`, `subjectOutcome`) whose schema the profile declares.
4. **Delivery decision and subject outcome are separate fields everywhere** (`deliveryDecision`:
   ACCEPT, REJECT or INCONCLUSIVE; `subjectOutcome` validated against the profile's
   `subjectOutcomeSchemaRef`). Only ACCEPT and REJECT reach the chain, as in v1.
5. **Plugins are reviewed code, registered statically.** Each category is a workspace package under
   `categories/` implementing the `packages/plugin-sdk` interfaces (PRD v2 §8). No dynamic loading and no
   provider-supplied verifier ever runs in the API process. A published profile version records the hash
   of its descriptor; a job is evaluated only by the exact profile version its agreement names.
6. **Signing stays outside plugins.** The evaluator's signer checks the job's profile version, committed
   evidence, assigned evaluator and deadline before it signs; profile code never sees a key.
7. **API:** a `/v2` namespace beside `/v1`. `/v1` stays served unchanged. Where practical, `/v1` handlers
   become adapters onto the generic core, guarded by the compatibility and integration suites.
8. **Database:** additive migrations from `0004`. New tables for categories, capabilities and profile
   versions; nullable category and profile columns on existing tables, backfilled to `software.api` /
   `api-replay-v1` only for rows verified to be API-replay services. No historical row is rewritten or
   deleted.
9. **Vocabulary:** v2 keeps v1's lowercase enum style. Data classes stay
   `public | internal | confidential | restricted`. v2 runtime tiers are `external | managed | private`
   (v1's `customer_hosted` maps to `private` in the adapter). Risk tiers are `low | supervised | restricted`.
10. **Catalog status comes from evidence.** A category or service version is `planned`, `implemented`,
    `tested_local`, `tested_aevum`, `active_testnet`, `approved_pilot` or `suspended`. Moving past
    `implemented` requires a recorded evidence reference (test run or transaction); nothing becomes
    hireable while `planned` or `implemented` (PRD v2 M-02).

## Consequences

- Every new category costs a plugin package, schemas, gold fixtures and a reference provider, but no
  contract change and no change to the money types. Step 6 (`data.transform`) is the proof.
- Two agreement shapes coexist. The quote, funding, indexing and settlement paths treat them alike
  because they only see `termsHash`; the evaluator dispatches on the agreement's profile.
- The v1 suite and the deployed contracts remain the regression anchor until a reviewed ADR retires v1.

## Change process

A change to anything in the compatibility baseline needs a new ADR that names the funded jobs, clients and
deployments it affects. Regenerating `compat/v1-baseline.json` without one is a defect.
