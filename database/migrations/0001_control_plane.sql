-- Step 3 control plane (PRD §23). Conventions:
--   * internal IDs are prefixed ULIDs (text); chain identifiers (bytes32, addresses) are separate columns
--   * every tenant-owned row carries org_id; child rows reference (org_id, id) so a row can never point
--     at another tenant's parent
--   * token amounts are NUMERIC(78,0) (uint256 range); times are timestamptz (UTC)
--   * addresses are stored lowercase; bytes32 values lowercase 0x-hex

CREATE TABLE organizations (
  id          text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('customer', 'provider', 'platform')),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A principal is anything that authenticates: a human (wallet sign-in) or a service principal.
CREATE TABLE principals (
  id            text PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('human', 'service')),
  org_id        text REFERENCES organizations (id),          -- service principals belong to one org
  name          text NOT NULL,
  scopes        text[] NOT NULL DEFAULT '{}',                 -- service principals only
  secret_hash   bytea,                                        -- service principals only (sha256)
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'service') = (org_id IS NOT NULL AND secret_hash IS NOT NULL))
);

CREATE TABLE memberships (
  org_id        text NOT NULL REFERENCES organizations (id),
  principal_id  text NOT NULL REFERENCES principals (id),
  role          text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, principal_id)
);

-- ADR-002: one active binding per address; rotation keeps history (revoked_at).
CREATE TABLE wallet_bindings (
  id            text PRIMARY KEY,
  principal_id  text NOT NULL REFERENCES principals (id),
  address       text NOT NULL CHECK (address ~ '^0x[0-9a-f]{40}$'),
  chain_id      integer NOT NULL,
  verified_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz
);
CREATE UNIQUE INDEX wallet_bindings_active ON wallet_bindings (address) WHERE revoked_at IS NULL;

-- Sign-in challenges: nonce stored hashed, single use, short TTL (ADR-002).
CREATE TABLE auth_challenges (
  id           text PRIMARY KEY,
  address      text NOT NULL,
  nonce_hash   bytea NOT NULL,
  message      text NOT NULL,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz
);

-- Opaque bearer tokens (sessions and service-principal access tokens). Only the hash is stored.
CREATE TABLE access_tokens (
  token_hash    bytea PRIMARY KEY,
  principal_id  text NOT NULL REFERENCES principals (id),
  kind          text NOT NULL CHECK (kind IN ('session', 'service')),
  scopes        text[] NOT NULL DEFAULT '{}',
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX access_tokens_principal ON access_tokens (principal_id);

-- ---------------------------------------------------------------- registry (PRD §07)

CREATE TABLE providers (
  id            text PRIMARY KEY,
  org_id        text NOT NULL REFERENCES organizations (id),
  display_name  text NOT NULL,
  first_party   boolean NOT NULL DEFAULT false,   -- PRD §07: first-party providers are visibly identified
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  UNIQUE (org_id)                                   -- P0: one provider profile per provider org
);

-- Endpoint ownership proofs: the provider serves `token` at
-- <origin>/.well-known/fedora-challenge/<id> over HTTPS.
CREATE TABLE endpoint_challenges (
  id            text PRIMARY KEY,
  org_id        text NOT NULL,
  provider_id   text NOT NULL,
  origin        text NOT NULL,
  token         text NOT NULL,
  expires_at    timestamptz NOT NULL,
  verified_at   timestamptz,
  failure       text,
  FOREIGN KEY (org_id, provider_id) REFERENCES providers (org_id, id)
);
CREATE UNIQUE INDEX endpoint_verified_origin
  ON endpoint_challenges (provider_id, origin) WHERE verified_at IS NOT NULL;

CREATE TABLE services (
  id            text PRIMARY KEY,
  org_id        text NOT NULL,
  provider_id   text NOT NULL,
  slug          text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  capability    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, provider_id) REFERENCES providers (org_id, id),
  UNIQUE (org_id, id),
  UNIQUE (provider_id, slug)
);

CREATE TABLE service_versions (
  id                    text PRIMARY KEY,
  org_id                text NOT NULL,
  service_id            text NOT NULL,
  version               text NOT NULL,
  version_major         integer NOT NULL,
  version_minor         integer NOT NULL,
  version_patch         integer NOT NULL,
  manifest              jsonb NOT NULL,       -- parsed copy for queries
  manifest_jcs          text NOT NULL,        -- exact canonical bytes (RFC 8785) that were hashed
  service_version_hash  text NOT NULL UNIQUE CHECK (service_version_hash ~ '^0x[0-9a-f]{64}$'),
  manifest_signature    text NOT NULL,
  payout_address        text NOT NULL CHECK (payout_address ~ '^0x[0-9a-f]{40}$'),
  price_base_units      numeric(78,0) NOT NULL CHECK (price_base_units > 0),
  endpoint              text NOT NULL,
  status                text NOT NULL CHECK (status IN ('DRAFT','ENDPOINT_VERIFIED','QUALIFYING','QUALIFIED',
                          'FAILED','ACTIVE','SUSPENDED','EXPIRED','RETIRED')),
  row_version           integer NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  published_at          timestamptz,
  FOREIGN KEY (org_id, service_id) REFERENCES services (org_id, id),
  UNIQUE (org_id, id),
  UNIQUE (service_id, version)
);

-- Published manifests are immutable (FR-02): only status bookkeeping may change.
CREATE FUNCTION service_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.manifest IS DISTINCT FROM OLD.manifest OR NEW.manifest_jcs IS DISTINCT FROM OLD.manifest_jcs
     OR NEW.service_version_hash IS DISTINCT FROM OLD.service_version_hash
     OR NEW.manifest_signature IS DISTINCT FROM OLD.manifest_signature
     OR NEW.payout_address IS DISTINCT FROM OLD.payout_address
     OR NEW.price_base_units IS DISTINCT FROM OLD.price_base_units
     OR NEW.endpoint IS DISTINCT FROM OLD.endpoint OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.service_id IS DISTINCT FROM OLD.service_id OR NEW.org_id IS DISTINCT FROM OLD.org_id THEN
    RAISE EXCEPTION 'service version % is immutable', OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_versions_immutable BEFORE UPDATE ON service_versions
  FOR EACH ROW EXECUTE FUNCTION service_versions_immutable();
CREATE TRIGGER service_versions_no_delete BEFORE DELETE ON service_versions
  FOR EACH ROW EXECUTE FUNCTION service_versions_immutable();

-- Each qualification run is a new immutable assessment (PRD §07). Results are recorded once.
CREATE TABLE qualifications (
  id                  text PRIMARY KEY,
  org_id              text NOT NULL,           -- the provider org
  service_version_id  text NOT NULL,
  profile             text NOT NULL,
  status              text NOT NULL CHECK (status IN ('QUALIFYING', 'QUALIFIED', 'FAILED')),
  suite_hash          text,
  report              jsonb,
  report_hash         text,
  recorded_by         text REFERENCES principals (id),
  requested_at        timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  expires_at          timestamptz,
  FOREIGN KEY (org_id, service_version_id) REFERENCES service_versions (org_id, id),
  CHECK (status = 'QUALIFYING' OR (completed_at IS NOT NULL AND report_hash IS NOT NULL)),
  CHECK (status <> 'QUALIFIED' OR expires_at IS NOT NULL)
);
CREATE INDEX qualifications_active ON qualifications (service_version_id, expires_at) WHERE status = 'QUALIFIED';
CREATE UNIQUE INDEX qualifications_one_running ON qualifications (service_version_id) WHERE status = 'QUALIFYING';

-- ---------------------------------------------------------------- customer authority (PRD §09)

CREATE TABLE targets (
  id            text PRIMARY KEY,
  org_id        text NOT NULL REFERENCES organizations (id),
  name          text NOT NULL,
  base_url      text NOT NULL,
  revision      text NOT NULL CHECK (revision ~ '^sha256:[0-9a-f]{64}$'),
  data_class    text NOT NULL CHECK (data_class IN ('public', 'internal', 'confidential', 'restricted')),
  production    boolean NOT NULL DEFAULT false CHECK (production = false),   -- P0: staging/fixture only
  suites        jsonb NOT NULL,          -- [{suiteId, suiteHash, profile}]
  approved_by   text NOT NULL REFERENCES principals (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  UNIQUE (org_id, id)
);

CREATE TABLE mandates (
  id                text PRIMARY KEY,
  org_id            text NOT NULL REFERENCES organizations (id),
  chain_id          integer NOT NULL,
  vault             text NOT NULL CHECK (vault ~ '^0x[0-9a-f]{40}$'),
  owner_address     text NOT NULL CHECK (owner_address ~ '^0x[0-9a-f]{40}$'),
  mandate_id        text NOT NULL CHECK (mandate_id ~ '^0x[0-9a-f]{64}$'),
  agent_address     text NOT NULL CHECK (agent_address ~ '^0x[0-9a-f]{40}$'),
  valid_from        bigint NOT NULL,
  valid_until       bigint NOT NULL,
  max_job_duration  bigint NOT NULL,
  total_cap         numeric(78,0) NOT NULL,
  daily_cap         numeric(78,0) NOT NULL,
  per_job_cap       numeric(78,0) NOT NULL,
  allowed           jsonb NOT NULL,     -- [{serviceVersionId, serviceVersionHash, provider, evaluator}]
  status            text NOT NULL CHECK (status IN ('PREPARED', 'ACTIVE', 'REVOKED')),
  policy_version    integer NOT NULL DEFAULT 1,
  row_version       integer NOT NULL DEFAULT 1,
  synced_at         timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chain_id, vault, mandate_id),
  UNIQUE (org_id, id)
);

-- ---------------------------------------------------------------- procurement (PRD §10)

CREATE TABLE quotes (
  id                    text PRIMARY KEY,
  org_id                text NOT NULL,            -- buyer org
  provider_org_id       text NOT NULL REFERENCES organizations (id),
  service_version_id    text NOT NULL REFERENCES service_versions (id),
  target_id             text NOT NULL,
  mandate_row_id        text NOT NULL,
  requested_by          text NOT NULL REFERENCES principals (id),
  job_id                text NOT NULL UNIQUE CHECK (job_id ~ '^0x[0-9a-f]{64}$'),
  agreement             jsonb NOT NULL,
  agreement_jcs         text NOT NULL,
  terms_hash            text NOT NULL CHECK (terms_hash ~ '^0x[0-9a-f]{64}$'),
  worker_fee            numeric(78,0) NOT NULL,
  evaluator_fee         numeric(78,0) NOT NULL,
  platform_fee          numeric(78,0) NOT NULL,
  quote_expiry          timestamptz NOT NULL,
  status                text NOT NULL CHECK (status IN ('PENDING_SIGNATURE', 'SIGNED', 'DECLINED')),
  provider_signature    text,
  signed_at             timestamptz,
  row_version           integer NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, target_id) REFERENCES targets (org_id, id),
  FOREIGN KEY (org_id, mandate_row_id) REFERENCES mandates (org_id, id),
  UNIQUE (org_id, id),
  CHECK ((status = 'SIGNED') = (provider_signature IS NOT NULL))
);
CREATE INDEX quotes_provider_pending ON quotes (provider_org_id, status, quote_expiry);

-- Agreements are immutable once created (FR-04); only the signature fields are filled in once.
CREATE FUNCTION quotes_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'quotes are never deleted'; END IF;
  IF NEW.agreement IS DISTINCT FROM OLD.agreement OR NEW.agreement_jcs IS DISTINCT FROM OLD.agreement_jcs
     OR NEW.terms_hash IS DISTINCT FROM OLD.terms_hash OR NEW.job_id IS DISTINCT FROM OLD.job_id
     OR (OLD.provider_signature IS NOT NULL AND NEW.provider_signature IS DISTINCT FROM OLD.provider_signature) THEN
    RAISE EXCEPTION 'quote % terms are immutable', OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quotes_immutable BEFORE UPDATE OR DELETE ON quotes
  FOR EACH ROW EXECUTE FUNCTION quotes_immutable();

-- ---------------------------------------------------------------- reliability plumbing (PRD §21, §23)

CREATE TABLE idempotency_keys (
  principal_id     text NOT NULL,
  route            text NOT NULL,
  key              text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
  request_hash     text NOT NULL,
  status           text NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  response_status  integer,
  response_body    jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal_id, route, key)
);

CREATE TABLE outbox (
  event_id        text PRIMARY KEY,
  org_id          text,
  type            text NOT NULL,
  payload         jsonb NOT NULL,
  payload_hash    text NOT NULL,
  correlation_id  text NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  attempts        integer NOT NULL DEFAULT 0,
  leased_until    timestamptz,
  published_at    timestamptz
);
CREATE INDEX outbox_pending ON outbox (occurred_at) WHERE published_at IS NULL;

CREATE TABLE inbox (
  consumer      text NOT NULL,
  event_id      text NOT NULL,
  processed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);

-- Append-only audit trail (PRD §23). Metadata is redacted by the writer; never secrets.
CREATE TABLE audit_events (
  id              text PRIMARY KEY,
  org_id          text,
  actor_id        text,
  action          text NOT NULL,
  decision        text NOT NULL CHECK (decision IN ('ALLOW', 'DENY', 'INFO')),
  reason          text,
  subject         text,
  correlation_id  text NOT NULL,
  metadata        jsonb NOT NULL DEFAULT '{}',
  occurred_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_org ON audit_events (org_id, id);

CREATE FUNCTION audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END $$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_append_only();
