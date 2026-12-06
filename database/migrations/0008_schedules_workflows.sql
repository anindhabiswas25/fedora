-- Step 11 (docs/adr/014-schedules-and-workflows.md): scheduled procurement and bounded workflows. Additive.
--
-- The platform owns the durable state; the buyer's own signer funds. One run per planned slot is a unique
-- key (S-01). A workflow's budget is reserved atomically per step and its definition is validated before
-- anything is quoted (W-01). Funding is reconciled against the job's on-chain state before every attempt,
-- and JobEscrow refuses a second fundJob for the same jobId (W-02).

CREATE TABLE schedules (
  id                  text PRIMARY KEY,                                   -- sch_<ulid>
  org_id              text NOT NULL REFERENCES organizations (id),
  created_by          text NOT NULL REFERENCES principals (id),
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  intent              jsonb NOT NULL,                                     -- the intent quoted for every run
  cadence             jsonb NOT NULL,                                     -- {kind:"interval"|"daily", ...}
  start_at            bigint NOT NULL,                                    -- Unix seconds
  end_at              bigint,
  max_runs            integer NOT NULL CHECK (max_runs BETWEEN 1 AND 10000),
  max_total           numeric(78, 0) NOT NULL CHECK (max_total > 0),      -- gross budget, base units
  missed_run_policy   text NOT NULL CHECK (missed_run_policy IN ('run-all', 'latest-only')),
  reserved            numeric(78, 0) NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= max_total),
  runs_created        integer NOT NULL DEFAULT 0 CHECK (runs_created >= 0 AND runs_created <= max_runs),
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAUSED', 'CANCELLED', 'COMPLETED')),
  status_reason       text,
  row_version         integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE schedule_runs (
  id            text PRIMARY KEY,                                         -- srun_<ulid>
  schedule_id   text NOT NULL REFERENCES schedules (id),
  planned_at    bigint NOT NULL,                                          -- the slot, Unix seconds
  status        text NOT NULL CHECK (status IN ('PLANNED', 'QUOTED', 'SKIPPED', 'FAILED')),
  reserved      numeric(78, 0) NOT NULL DEFAULT 0,
  quote_id      text REFERENCES quotes (id),
  reason        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (schedule_id, planned_at)                                        -- S-01: one run per planned slot
);

CREATE TABLE workflows (
  id              text PRIMARY KEY,                                       -- wf_<ulid>
  org_id          text NOT NULL REFERENCES organizations (id),
  created_by      text NOT NULL REFERENCES principals (id),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  definition      jsonb NOT NULL,
  definition_hash text NOT NULL CHECK (definition_hash ~ '^sha256:[0-9a-f]{64}$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, definition_hash)
);
CREATE TRIGGER workflows_append_only BEFORE UPDATE OR DELETE ON workflows
  FOR EACH ROW EXECUTE FUNCTION append_only();

CREATE TABLE workflow_runs (
  id              text PRIMARY KEY,                                       -- wrun_<ulid>
  workflow_id     text NOT NULL REFERENCES workflows (id),
  org_id          text NOT NULL REFERENCES organizations (id),
  created_by      text NOT NULL REFERENCES principals (id),
  mandate_id      text NOT NULL,
  budget          numeric(78, 0) NOT NULL CHECK (budget > 0),
  reserved        numeric(78, 0) NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= budget),
  status          text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  status_reason   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workflow_steps (
  run_id          text NOT NULL REFERENCES workflow_runs (id),
  step_id         text NOT NULL,
  attempt         integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 2),
  status          text NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'QUOTED', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  reserved        numeric(78, 0) NOT NULL DEFAULT 0,
  quote_id        text REFERENCES quotes (id),
  reason          text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, step_id)
);
