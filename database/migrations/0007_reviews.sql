-- Step 9 (docs/adr/012-human-review.md): human review as evaluator of record. Additive.
--
-- A review is opened by the platform's automated assistant with its proposal (an unsigned verdict record)
-- and closed exactly once by the reviewer named in the agreement, whose own signed verdict is stored in
-- `evaluations` like any other and relayed by the keeper. No decision before the review deadline: the job
-- expires on chain and the vault is refunded.

CREATE TABLE reviews (
  id                 text PRIMARY KEY,                                   -- rev_<ulid>
  job_row_id         text NOT NULL REFERENCES jobs (id),
  org_id             text NOT NULL REFERENCES organizations (id),          -- the buyer
  reviewer           text NOT NULL CHECK (reviewer ~ '^0x[0-9a-f]{40}$'),  -- = agreement.evaluator
  evidence_hash      text NOT NULL,
  proposal           jsonb NOT NULL,                                     -- automated record, never signed
  proposal_decision  text NOT NULL CHECK (proposal_decision IN ('ACCEPT', 'REJECT', 'INCONCLUSIVE')),
  proposal_reason    text NOT NULL,
  status             text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DECIDED')),
  decision           text CHECK (decision IN ('ACCEPT', 'REJECT')),
  reason_code        text,
  decided_by         text REFERENCES principals (id),
  evaluation_id      text REFERENCES evaluations (id),
  decided_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_row_id, evidence_hash),
  CHECK ((status = 'DECIDED') = (decision IS NOT NULL AND decided_by IS NOT NULL
                                  AND evaluation_id IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX reviews_reviewer_open ON reviews (reviewer) WHERE status = 'OPEN';

-- A review changes once, from OPEN to DECIDED, and only in its decision columns; it is never deleted.
CREATE FUNCTION reviews_decide_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'reviews are never deleted'; END IF;
  IF OLD.status <> 'OPEN' OR NEW.status <> 'DECIDED'
     OR NEW.id <> OLD.id OR NEW.job_row_id <> OLD.job_row_id OR NEW.org_id <> OLD.org_id
     OR NEW.reviewer <> OLD.reviewer OR NEW.evidence_hash <> OLD.evidence_hash
     OR NEW.proposal <> OLD.proposal OR NEW.proposal_decision <> OLD.proposal_decision
     OR NEW.proposal_reason <> OLD.proposal_reason OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a review is decided once and its proposal never changes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reviews_decide_once BEFORE UPDATE OR DELETE ON reviews
  FOR EACH ROW EXECUTE FUNCTION reviews_decide_once();
