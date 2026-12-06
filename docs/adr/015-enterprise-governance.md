# ADR-015: enterprise governance (roles, tenant policy, private catalogs, evidence exports)

- Status: accepted for testnet (Step 13). Tested locally; not run on Aevum.
- Date: 2026-12-06
- Context: plan Step 13 (ENT-01); PRD v2 §19.1; exit tests E-01 and E-03.

## Decision

### Roles with separation of duties

The PRD v2 §19.1 roles join the existing `owner`, `admin` and `member`. Migration 0009 widens the
membership check.

| Role | May | May not |
| --- | --- | --- |
| `security_admin` | targets, policy, members, service principals | approve spending, fund, or grant money roles |
| `finance_approver` | mandates, preparing and funding jobs | change policy or members |
| `operator` | buyer side: quote, prepare, read; provider side: deliver and sign quotes | approve mandates, export |
| `provider_manager` | the provider's registry and quote signing | — |
| `reviewer` | read | write |
| `auditor` | read and export evidence under policy | buy or change anything |

Rules:

- Only an owner grants or removes `owner`, `admin` or `finance_approver`.
- Nobody changes their own membership, and an organization keeps at least one owner.
- **No escalation through service principals:** a principal's scopes must be a subset of its creator's
  scopes. Owners and admins hold every scope, so nothing changes for them.
- Withdrawals stay with the vault's owner wallet, on chain.

### Tenant policy (`GET`/`PUT /v2/policy`)

The policy is a versioned document (`fedora.tenant-policy` 1.0); every version is kept in an append-only
history table. It holds two kinds of rules:

- **Allowlists** for categories, provider organizations, profiles, service versions and runtime tiers, plus
  a maximum data class. An absent list means no restriction. They are enforced in intent resolution, so
  they apply to every quote, schedule run and workflow step, and in mandate preparation.
- **Export destinations,** each an origin with a classification (`tenant-private` or `public`) and a
  maximum data class. A public destination may only receive public evidence: the policy itself is refused
  otherwise.

### Private catalogs

- **Visibility:** `POST /v2/services` accepts `visibility: "private"`.
- **Access grants:** the provider grants or revokes named customer tenants through
  `/v2/services/{id}/access/grant|revoke`.
- **Enforcement:** `loadVersions` now requires a viewer. A private version is visible only to its own
  provider, to granted tenants, and to the platform organization (for qualification). Everyone else gets
  exactly the answer for a version that does not exist (E-01). That covers listings, category counts,
  intent resolution and quotes, mandate approval, and direct reads. The compiler enforces that every call
  site passes a viewer.

### Evidence exports (`POST /v2/jobs/{jobId}/evidence/exports`)

- **Who:** the buyer's own jobs only; anyone else gets NOT_FOUND. The scope is `exports:create`, held by
  owners, admins and auditors.
- **What:** the bundle is the manifest plus the verified files, each re-hashed before sending.
- **How:** pushed once through `guardedPost` (`@fedora/netguard`): no redirects, a public pinned address,
  capped time and answer. The bundle's sha256 is sent as a header and recorded.
- **Data class:** the evidence's class is the agreement's data class, raised to at least `internal` for a
  private-catalog service.
- **Refusals (E-03):**
  - the destination is not https, or its origin is not listed (`DESTINATION_NOT_APPROVED`)
  - non-public evidence to a public destination (`PRIVATE_EVIDENCE_TO_PUBLIC_ENDPOINT`)
  - a class above the destination's ceiling (`DATA_CLASS_EXCEEDS_DESTINATION`)
- **Records:** every attempt, delivered, blocked or failed, is recorded in the append-only
  `evidence_exports` table and audited.

**Local tests:** `EXPORT_ALLOW_LOCAL_HTTP=1` permits `http://127.0.0.1` destinations. It is refused on a
public chain, like the other local-only switches.

## Consequences and limits

- **`enterprise.private` stays `planned`.** Private visibility already works in every category. The
  customer-controlled runtime the category needs is the Step 14 gateway, and the managed runtime is not
  built either.
- **No SSO, OIDC or SCIM.** Identity stays wallet sign-in plus scoped service principals, as the PRD allows.
- **No break-glass flow.**
- **One evidence destination per export call.** A failed delivery is recorded, not retried automatically.
