-- Step 5 execution and settlement loop (PRD §13, §16, §17, §22, §23).
-- Funds are authoritative on chain. Every job projection below is DERIVED from canonical chain events by
-- the indexer, so an orphaned block is undone by marking its events non-canonical and re-deriving.

-- Event envelopes carry a monotonic sequence (PRD §22).
ALTER TABLE outbox ADD COLUMN sequence bigserial;

-- ---------------------------------------------------------------- chain index

-- One cursor per (chain, contract). last_block is the highest block fully scanned at the confirmation depth.
CREATE TABLE chain_cursors (
  chain_id     integer NOT NULL,
  contract     text NOT NULL CHECK (contract ~ '^0x[0-9a-f]{40}$'),
  last_block   bigint NOT NULL,
  last_hash    text NOT NULL CHECK (last_hash ~ '^0x[0-9a-f]{64}$'),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, contract)
);

-- Block hashes the indexer relied on (cursor blocks and blocks that carried events). Re-checked on every
-- scan; a mismatch means a reorg and triggers orphan rollback.
CREATE TABLE chain_blocks (
  chain_id     integer NOT NULL,
  number       bigint NOT NULL,
  hash         text NOT NULL CHECK (hash ~ '^0x[0-9a-f]{64}$'),
  block_time   bigint NOT NULL,
  PRIMARY KEY (chain_id, number)
);

CREATE TABLE chain_events (
  id            bigserial PRIMARY KEY,
  chain_id      integer NOT NULL,
  contract      text NOT NULL,
  block_number  bigint NOT NULL,
  block_hash    text NOT NULL,
  block_time    bigint NOT NULL,
  tx_hash       text NOT NULL CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  log_index     integer NOT NULL,
  name          text NOT NULL CHECK (name IN ('JobFunded', 'EvidenceSubmitted', 'JobFinalized',
                                               'ClaimCredited', 'ClaimPaid')),
  job_id        text NOT NULL CHECK (job_id ~ '^0x[0-9a-f]{64}$'),
  args          jsonb NOT NULL,                 -- decoded args; uint256 as decimal strings
  canonical     boolean NOT NULL DEFAULT true,
  orphaned_at   timestamptz,
  indexed_at    timestamptz NOT NULL DEFAULT now(),
  -- the same log in the same block is stored once, however often overlapping scans see it
  UNIQUE (chain_id, block_hash, log_index)
);
CREATE INDEX chain_events_job ON chain_events (chain_id, job_id, block_number, log_index) WHERE canonical;
-- at most one canonical copy of a log position
CREATE UNIQUE INDEX chain_events_canonical_position
  ON chain_events (chain_id, block_number, log_index) WHERE canonical;

-- ---------------------------------------------------------------- jobs (PRD §13, §23)

CREATE TABLE jobs (
  id                 text PRIMARY KEY,              -- job_<ulid>
  org_id             text NOT NULL,                 -- buyer org
  provider_org_id    text NOT NULL REFERENCES organizations (id),
  quote_id           text NOT NULL UNIQUE,
  chain_id           integer NOT NULL,
  job_id             text NOT NULL UNIQUE CHECK (job_id ~ '^0x[0-9a-f]{64}$'),
  terms_hash         text NOT NULL,
  -- projection of canonical chain state; FUNDING_PENDING until a confirmed JobFunded with matching terms
  status             text NOT NULL CHECK (status IN ('FUNDING_PENDING', 'FUNDED', 'SUBMITTED',
                       'COMPLETED', 'REJECTED', 'EXPIRED')),
  -- dispatch is a separate axis: a job is offered to its provider only while canonically FUNDED
  dispatch           text NOT NULL DEFAULT 'NOT_DISPATCHED'
                       CHECK (dispatch IN ('NOT_DISPATCHED', 'DISPATCHED', 'STOPPED')),
  funded_tx          text,
  funded_block       bigint,
  funded_at          bigint,                        -- chain block time (Unix seconds)
  evidence_hash      text,
  evidence_tx        text,
  final_tx           text,
  final_at           bigint,
  reason_hash        text,
  delivery_deadline  bigint NOT NULL,
  review_deadline    bigint NOT NULL,
  terms_mismatch     boolean NOT NULL DEFAULT false, -- a JobFunded for this id with other terms was seen
  row_version        integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, quote_id) REFERENCES quotes (org_id, id),
  UNIQUE (org_id, id)
);
CREATE INDEX jobs_provider_dispatch ON jobs (provider_org_id, dispatch, status);
CREATE INDEX jobs_open ON jobs (status) WHERE status IN ('FUNDED', 'SUBMITTED');

-- Tx hashes a client reported for funding. Tracking only: a job is never FUNDED because a hash exists
-- (PRD §22, API-T06). The reconciler records what the receipt actually shows.
CREATE TABLE funding_submissions (
  tx_hash        text NOT NULL CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  job_row_id     text NOT NULL REFERENCES jobs (id),
  submitted_by   text NOT NULL REFERENCES principals (id),
  observation    text NOT NULL DEFAULT 'PENDING'
                   CHECK (observation IN ('PENDING', 'NOT_FOUND', 'REVERTED', 'NO_FUNDING_EVENT',
                                          'FUNDING_EVENT_SEEN')),
  checked_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_row_id, tx_hash)
);

-- ---------------------------------------------------------------- execution (PRD §16, §23)

-- One row per provider attempt. Leases never overlap: at most one LEASED/ACKED attempt per job.
CREATE TABLE executions (
  id                text PRIMARY KEY,               -- exec_<ulid>
  job_row_id        text NOT NULL REFERENCES jobs (id),
  provider_org_id   text NOT NULL REFERENCES organizations (id),
  attempt_no        integer NOT NULL CHECK (attempt_no BETWEEN 1 AND 10),
  attempt_id        text NOT NULL UNIQUE CHECK (attempt_id ~ '^attempt_[A-Za-z0-9]{1,64}$'),
  lease_token_hash  bytea NOT NULL,                 -- job-scoped credential; only the hash is stored
  lease_until       timestamptz NOT NULL,
  status            text NOT NULL CHECK (status IN ('LEASED', 'ACKED', 'DELIVERED', 'REFUSED', 'ABANDONED')),
  refusal           text[],
  evidence_hash     text,
  manifest          jsonb,
  manifest_jcs      text,
  delivery_signature text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  acked_at          timestamptz,
  delivered_at      timestamptz,
  UNIQUE (job_row_id, attempt_no)
);
CREATE UNIQUE INDEX executions_one_active ON executions (job_row_id) WHERE status IN ('LEASED', 'ACKED');
CREATE UNIQUE INDEX executions_one_delivery ON executions (job_row_id) WHERE status = 'DELIVERED';

CREATE TABLE artifacts (
  id             bigserial PRIMARY KEY,
  job_row_id     text NOT NULL REFERENCES jobs (id),
  execution_id   text NOT NULL REFERENCES executions (id),
  name           text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9._-]{0,62}$' AND name NOT LIKE '%..%'),
  media_type     text NOT NULL,
  sha256         text NOT NULL CHECK (sha256 ~ '^sha256:[0-9a-f]{64}$'),
  bytes          integer NOT NULL CHECK (bytes BETWEEN 0 AND 1048576),
  storage_key    text NOT NULL UNIQUE,
  status         text NOT NULL CHECK (status IN ('PENDING_UPLOAD', 'VERIFIED')),
  verified_at    timestamptz,
  deleted_at     timestamptz,                       -- content gone; digest remains (PRD §17)
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (execution_id, name)
);

-- ---------------------------------------------------------------- evaluation (PRD §18)

-- Immutable evaluation records: one per evaluator run. INCONCLUSIVE runs are recorded and never signed.
CREATE TABLE evaluations (
  id               text PRIMARY KEY,                -- eval_<ulid>
  job_row_id       text NOT NULL REFERENCES jobs (id),
  evaluator        text NOT NULL CHECK (evaluator ~ '^0x[0-9a-f]{40}$'),
  evidence_hash    text NOT NULL,
  run_no           integer NOT NULL,
  decision         text NOT NULL CHECK (decision IN ('ACCEPT', 'REJECT', 'INCONCLUSIVE')),
  reason_code      text NOT NULL,
  subject_outcome  text NOT NULL,
  record           jsonb NOT NULL,
  reason_hash      text,
  signature        text,
  valid_until      bigint,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_row_id, run_no),
  CHECK ((decision = 'INCONCLUSIVE') = (signature IS NULL))
);
CREATE FUNCTION evaluations_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'evaluations are immutable';
END $$;
CREATE TRIGGER evaluations_immutable BEFORE UPDATE OR DELETE ON evaluations
  FOR EACH ROW EXECUTE FUNCTION evaluations_immutable();

-- ---------------------------------------------------------------- claims and keeper (PRD §13 SC-04)

-- Projection of ClaimCredited / ClaimPaid. credited minus paid is what the contract still owes.
CREATE TABLE claims (
  job_row_id    text NOT NULL REFERENCES jobs (id),
  beneficiary   text NOT NULL CHECK (beneficiary ~ '^0x[0-9a-f]{40}$'),
  credited      numeric(78,0) NOT NULL DEFAULT 0,
  paid          numeric(78,0) NOT NULL DEFAULT 0,
  credit_tx     text,
  paid_tx       text,
  PRIMARY KEY (job_row_id, beneficiary),
  CHECK (paid <= credited)
);

-- Transactions the keeper sent (settle relay, expire, claim). Reconciled by receipt and chain state,
-- never by retrying on an RPC error alone (PRD §23).
CREATE TABLE keeper_txs (
  id            bigserial PRIMARY KEY,
  job_row_id    text NOT NULL REFERENCES jobs (id),
  action        text NOT NULL CHECK (action IN ('settle', 'expire', 'claim')),
  beneficiary   text,
  tx_hash       text CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  status        text NOT NULL CHECK (status IN ('SENT', 'MINED', 'REVERTED', 'SUPERSEDED')),
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX keeper_txs_job ON keeper_txs (job_row_id, action);

-- Dead-lettered work (PRD §23): kept for operator replay with a stated reason.
CREATE TABLE dead_letters (
  id            bigserial PRIMARY KEY,
  queue         text NOT NULL,
  event_id      text NOT NULL,
  type          text NOT NULL,
  payload       jsonb NOT NULL,
  error         text NOT NULL,
  attempts      integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  replayed_at   timestamptz,
  replay_reason text,
  replayed_by   text
);
