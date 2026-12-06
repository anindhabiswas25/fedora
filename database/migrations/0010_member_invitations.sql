-- Step 13 security fix: adding someone to an organization needs their consent. A new member is invited;
-- the membership exists only once the invited principal accepts. Role changes of existing members stay
-- direct (with the same separation-of-duties rules).

CREATE TABLE member_invitations (
  id            text PRIMARY KEY,                                         -- inv_<ulid>
  org_id        text NOT NULL REFERENCES organizations (id),
  principal_id  text NOT NULL REFERENCES principals (id),
  role          text NOT NULL,
  invited_by    text NOT NULL REFERENCES principals (id),
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED')),
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz
);
CREATE UNIQUE INDEX member_invitations_one_pending ON member_invitations (org_id, principal_id)
  WHERE status = 'PENDING';
