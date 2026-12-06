# ADR-016: the customer gateway (`enterprise.private`, profile `tenant-policy-v1`)

- Status: accepted for testnet (Step 14). Tested locally; not run on Aevum.
- Date: 2026-12-06
- Context: plan Step 14 (GW-01); PRD v2 §19.2; exit test E-02.

## Problem

An enterprise wants a vendor's or its own service to run on **its** data, inside **its** network, under
**its** rules, and still be bought, checked and paid through Fedora. Raw data must not leave, the
platform must not be able to reach in, and the platform's evaluator cannot recompute what it cannot see.

## Decision

**The gateway** (`apps/gateway`) runs in the customer's network on the provider SDK. It only polls
outward and opens no port. It holds:

- **A local policy** (`fedora.gateway-policy` 1.0):
  - named connectors. Only `csv-file` exists: read-only files confined to the gateway's data directory.
  - their allowed operations and datasets
  - a minimum group size
  - an egress list, empty for `csv-file` connectors
- **A local append-only audit log,** hash-chained so an edited or deleted line is detectable.
- **Its own receipt key,** separate from the provider's key, which is used for quotes and on-chain
  submission.

**For each job, the gateway checks, before reading any data,** that:

- the profile is `tenant-policy-v1`
- the job names its own gateway key
- the agreed `policyHash` equals the sha256 of its local policy, so the buyer agreed to exactly these rules
- the connector is approved. Anything else is refused as `CONNECTOR_NOT_APPROVED` (**E-02**), recorded
  locally, and recorded by the platform through the refusal.
- the operation and dataset are approved
- the privacy threshold is not below its own

**When the checks pass, the gateway:**

1. runs the aggregation locally, suppressing groups below the threshold
2. keeps the raw evidence in its retention directory
3. returns only a redacted, aggregate-only `report.json`, which commits to the raw evidence by sha256
4. returns a `receipt.json` signed (EIP-191) with its gateway key over the report's sha256

**The agreement carries references, never data:** connector and dataset names, the gateway address and the
policy hash.

**The profile, `tenant-policy-v1`** (category `enterprise.private`, `a0-integrity` only):

| Check | Result if it fails |
| --- | --- |
| Both files are well formed, and the report's schema cannot carry a row | REJECT `MALFORMED_OUTPUT` |
| Job, terms, gateway, policy, connector, operation and dataset match the agreement | REJECT `SCOPE_MISMATCH` |
| The receipt commits to `report.json` and is signed by the agreed gateway key | REJECT `UNSIGNED_EXECUTION` |
| No group is below the agreed threshold, and no column the agreement did not ask for | REJECT `PRIVACY_VIOLATION` |
| The manifest summary matches | REJECT `SUMMARY_MISMATCH` |

**The outcome states plainly** that the correctness of the private computation and the contents of the
private data are **not assessed**: they rest on the customer's own gateway. This is an attestation, not a
verification.

**Platform changes:**

- A `private`-runtime version has no endpoint to prove. It is ready to qualify at registration, and may
  request qualification without an endpoint.
- Combined with a private catalog (Step 13) and a tenant policy of `allowedRuntimeTiers: ["private"]`,
  nothing else is eligible for the work. **An offline gateway means the job expires and the vault is
  refunded, never a fallback to a public provider.**

## Alternatives not chosen

| Alternative | Why not |
| --- | --- |
| An inbound endpoint at the customer | Opens the customer's network to the platform; the PRD asks for outbound-only. |
| Uploading the data to a managed runtime | It is not built, and it defeats the purpose of keeping data in place. |
| Claiming verified execution | There is no hardware attestation, and the PRD forbids claiming it unless implemented. |

## Limits

- **One connector kind:** read-only local CSV, with aggregation only. There is no network connector, no
  write connector and no tool execution.
- **No hardware attestation.** The gateway's signature binds a key, not a machine.
- **No device registration or rotation API.** The gateway key is agreed per job (its address is in the
  agreement). Revoking it means changing the agreed address.
- **Credentials:** the provider service principal's secret and the keys live in the customer's
  environment, managed by the customer.
