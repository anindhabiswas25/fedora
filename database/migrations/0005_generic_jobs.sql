-- Step 5 (docs/PLAN-v2-platform.md, ADR-010 §8): quotes for any category. Additive: a v2 quote has a
-- target only when its profile needs one (api-replay-v1); a v1 quote still always has one. The normalized
-- intent a v2 quote was made from is kept for audit. No existing row changes.

ALTER TABLE quotes ALTER COLUMN target_id DROP NOT NULL;
ALTER TABLE quotes ADD COLUMN schema_version text NOT NULL DEFAULT '1.0' CHECK (schema_version IN ('1.0', '2.0'));
ALTER TABLE quotes ADD COLUMN intent jsonb;
ALTER TABLE quotes ADD CONSTRAINT quotes_shape CHECK (
  schema_version = agreement->>'schemaVersion'
  AND (schema_version = '2.0' OR (target_id IS NOT NULL AND intent IS NULL))
);
CREATE INDEX quotes_schema_version ON quotes (schema_version);
