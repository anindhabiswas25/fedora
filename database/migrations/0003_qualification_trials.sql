-- Step 8: qualification trials for third-party workers (PRD §07, §19).
-- The platform qualification runner turns each provider-run gold case into a trial: an unfunded agreement
-- against a fixture the runner hosts. The provider leases it through the same outbound channel as funded
-- work, runs it with its own worker, and delivers the evidence inline with an EIP-712 Delivery signature.
-- Nothing here moves money and nothing is submitted on chain; the evaluator replays the delivery exactly as
-- it would for a paid job, and the runner records what was observed.

CREATE TABLE qualification_trials (
  id                  text PRIMARY KEY,                                   -- trial_<ulid>
  qualification_id    text NOT NULL REFERENCES qualifications (id),
  provider_org_id     text NOT NULL REFERENCES organizations (id),
  case_id             text NOT NULL CHECK (case_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  trial_no            integer NOT NULL CHECK (trial_no BETWEEN 1 AND 10),
  agreement           jsonb NOT NULL,
  terms_hash          text NOT NULL CHECK (terms_hash ~ '^0x[0-9a-f]{64}$'),
  target_base_url     text NOT NULL,
  delivery_deadline   bigint NOT NULL,
  status              text NOT NULL CHECK (status IN ('PENDING', 'LEASED', 'DELIVERED', 'REFUSED', 'EXPIRED')),
  attempt_id          text UNIQUE CHECK (attempt_id ~ '^attempt_[A-Za-z0-9]{1,64}$'),
  lease_token_hash    bytea,                                              -- only the hash is stored
  lease_until         timestamptz,
  refusal             text[],
  manifest            jsonb,
  files               jsonb,                                              -- name -> base64 bytes
  evidence_hash       text,
  delivery_signature  text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz,
  UNIQUE (qualification_id, case_id, trial_no),
  CHECK (status <> 'LEASED' OR (lease_token_hash IS NOT NULL AND lease_until IS NOT NULL AND attempt_id IS NOT NULL)),
  CHECK (status <> 'DELIVERED' OR (manifest IS NOT NULL AND files IS NOT NULL AND evidence_hash IS NOT NULL
                                   AND delivery_signature IS NOT NULL))
);
CREATE INDEX qualification_trials_open ON qualification_trials (provider_org_id, id)
  WHERE status IN ('PENDING', 'LEASED');
