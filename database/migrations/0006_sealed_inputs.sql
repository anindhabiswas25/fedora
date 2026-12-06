-- Step 8 (docs/adr/011-sealed-inputs-and-code-sandbox.md): sealed evaluation inputs. A buyer stores
-- content (hidden acceptance tests, hidden assessment tasks) that only the evaluator reads; an agreement
-- commits to it by sha256 in `input.sealed`, so the provider sees the hash and never the content.
-- Additive; content is immutable and append-only.

CREATE TABLE sealed_inputs (
  id          text PRIMARY KEY,                                   -- sin_<ulid>
  org_id      text NOT NULL REFERENCES organizations (id),
  sha256      text NOT NULL CHECK (sha256 ~ '^sha256:[0-9a-f]{64}$'),
  media_type  text NOT NULL CHECK (media_type IN ('application/json', 'text/plain')),
  bytes       integer NOT NULL CHECK (bytes BETWEEN 1 AND 262144),
  content     bytea NOT NULL,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, sha256),
  CHECK (octet_length(content) = bytes)
);

CREATE TRIGGER sealed_inputs_append_only BEFORE UPDATE OR DELETE ON sealed_inputs
  FOR EACH ROW EXECUTE FUNCTION append_only();
