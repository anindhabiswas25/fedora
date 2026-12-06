-- Step 15 (docs/adr/017-leases-and-evaluator-network.md): service leases with atomic unit reservation,
-- and an external evaluator network with conflict checks. Additive.

ALTER TABLE organizations DROP CONSTRAINT organizations_kind_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_kind_check
  CHECK (kind IN ('customer', 'provider', 'platform', 'evaluator'));

-- An evaluator operator's signing key, registered with proof of key control; only the platform activates.
CREATE TABLE evaluators (
  id            text PRIMARY KEY,                                         -- evr_<ulid>
  org_id        text NOT NULL REFERENCES organizations (id),
  address       text NOT NULL UNIQUE CHECK (address ~ '^0x[0-9a-f]{40}$'),
  profiles      text[] NOT NULL,
  capacity      integer NOT NULL CHECK (capacity BETWEEN 1 AND 10000),
  conflicts     text[] NOT NULL DEFAULT '{}',                             -- declared conflicting org ids
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'SUSPENDED')),
  status_reason text,
  created_by    text NOT NULL REFERENCES principals (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- A lease: a time-limited entitlement to a number of jobs of one service version (PRD v2 §19.3). Each job
-- is still paid as a fixed-price escrow job; the lease limits and meters access, it holds no money.
CREATE TABLE leases (
  id                  text PRIMARY KEY,                                   -- lse_<ulid>
  provider_org_id     text NOT NULL REFERENCES organizations (id),
  buyer_org_id        text NOT NULL REFERENCES organizations (id),
  service_version_id  text NOT NULL REFERENCES service_versions (id),
  start_at            bigint NOT NULL,
  end_at              bigint NOT NULL CHECK (end_at > start_at),
  total_units         integer NOT NULL CHECK (total_units BETWEEN 1 AND 1000000),
  max_concurrent      integer NOT NULL CHECK (max_concurrent BETWEEN 1 AND 1000),
  status              text NOT NULL DEFAULT 'OFFERED' CHECK (status IN ('OFFERED', 'ACTIVE', 'DECLINED', 'REVOKED')),
  created_by          text NOT NULL REFERENCES principals (id),
  decided_by          text REFERENCES principals (id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- One row per quote made under a lease. RESERVED counts against both the units and the concurrency
-- limit; USED (the job was delivered and evaluated) consumes a unit; RELEASED gives it back.
CREATE TABLE lease_reservations (
  quote_id    text PRIMARY KEY REFERENCES quotes (id),
  lease_id    text NOT NULL REFERENCES leases (id),
  status      text NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED', 'USED', 'RELEASED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  settled_at  timestamptz
);
CREATE INDEX lease_reservations_lease ON lease_reservations (lease_id, status);
