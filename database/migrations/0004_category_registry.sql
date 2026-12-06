-- Step 3 (docs/PLAN-v2-platform.md, ADR-010 §8): category, profile and service-version registry v2.
-- Additive only: new tables, new nullable columns, and one relaxed constraint (service_versions.endpoint may
-- be NULL for a v2 private runtime; v1 rows still require it, enforced by a CHECK). No existing row is
-- rewritten except the one-time category backfill of verified API-replay rows (a NULL -> value fill).

-- ---------------------------------------------------------------- catalog status (ADR-010 §10)

CREATE DOMAIN catalog_status AS text CHECK (VALUE IN
  ('planned', 'implemented', 'tested_local', 'tested_aevum', 'active_testnet', 'approved_pilot', 'suspended'));

-- ---------------------------------------------------------------- categories (PRD v2 §4, §7)

CREATE TABLE categories (
  category_id      text PRIMARY KEY CHECK (category_id ~ '^[a-z][a-z0-9]{0,31}(\.[a-z][a-z0-9-]{0,31}){1,3}$'),
  definition       jsonb NOT NULL,
  definition_jcs   text NOT NULL,           -- exact canonical bytes (RFC 8785) that were hashed
  category_hash    text NOT NULL UNIQUE CHECK (category_hash ~ '^0x[0-9a-f]{64}$'),
  status           catalog_status NOT NULL,
  status_evidence  text,
  row_version      integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('planned', 'implemented', 'suspended') OR length(btrim(status_evidence)) > 0)
);

CREATE TABLE category_capabilities (
  category_id    text NOT NULL REFERENCES categories (category_id),
  capability_id  text NOT NULL CHECK (capability_id ~ '^[a-z][a-z0-9-]{0,31}(\.[a-z][a-z0-9-]{0,31}){1,3}$'),
  description    text NOT NULL,
  PRIMARY KEY (category_id, capability_id)
);

-- ---------------------------------------------------------------- profile versions (PRD v2 §8)

CREATE TABLE profile_versions (
  id                    text PRIMARY KEY,
  profile_id            text NOT NULL CHECK (profile_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*-v[0-9]+$'),
  version               text NOT NULL,
  version_major         integer NOT NULL,
  version_minor         integer NOT NULL,
  version_patch         integer NOT NULL,
  document              jsonb NOT NULL,
  document_jcs          text NOT NULL,
  profile_version_hash  text NOT NULL UNIQUE CHECK (profile_version_hash ~ '^0x[0-9a-f]{64}$'),
  max_risk              text NOT NULL CHECK (max_risk IN ('low', 'supervised', 'restricted')),
  status                catalog_status NOT NULL,
  status_evidence       text,
  row_version           integer NOT NULL DEFAULT 1,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (profile_id, version),
  CHECK (status IN ('planned', 'implemented', 'suspended') OR length(btrim(status_evidence)) > 0)
);

CREATE TABLE profile_version_categories (
  profile_version_id  text NOT NULL REFERENCES profile_versions (id),
  category_id         text NOT NULL REFERENCES categories (category_id),
  PRIMARY KEY (profile_version_id, category_id)
);

-- ---------------------------------------------------------------- immutability (PRD v2 §2: versions are immutable)

CREATE FUNCTION categories_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'category % cannot be deleted', OLD.category_id; END IF;
  IF NEW.definition IS DISTINCT FROM OLD.definition OR NEW.definition_jcs IS DISTINCT FROM OLD.definition_jcs
     OR NEW.category_hash IS DISTINCT FROM OLD.category_hash OR NEW.category_id IS DISTINCT FROM OLD.category_id THEN
    RAISE EXCEPTION 'category % is immutable', OLD.category_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER categories_immutable BEFORE UPDATE OR DELETE ON categories
  FOR EACH ROW EXECUTE FUNCTION categories_immutable();

CREATE FUNCTION profile_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'profile version % cannot be deleted', OLD.id; END IF;
  IF NEW.document IS DISTINCT FROM OLD.document OR NEW.document_jcs IS DISTINCT FROM OLD.document_jcs
     OR NEW.profile_version_hash IS DISTINCT FROM OLD.profile_version_hash
     OR NEW.profile_id IS DISTINCT FROM OLD.profile_id OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.max_risk IS DISTINCT FROM OLD.max_risk THEN
    RAISE EXCEPTION 'profile version % is immutable', OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER profile_versions_immutable BEFORE UPDATE OR DELETE ON profile_versions
  FOR EACH ROW EXECUTE FUNCTION profile_versions_immutable();

CREATE FUNCTION append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER category_capabilities_append_only BEFORE UPDATE OR DELETE ON category_capabilities
  FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE TRIGGER profile_version_categories_append_only BEFORE UPDATE OR DELETE ON profile_version_categories
  FOR EACH ROW EXECUTE FUNCTION append_only();

-- Every status change, with its evidence and actor (PRD v2 §28: status comes from evidence).
CREATE TABLE catalog_status_events (
  id            bigserial PRIMARY KEY,
  subject_kind  text NOT NULL CHECK (subject_kind IN ('category', 'profile_version')),
  subject_id    text NOT NULL,
  from_status   catalog_status,
  to_status     catalog_status NOT NULL,
  evidence      text,
  actor_id      text REFERENCES principals (id),   -- NULL: reviewed code at deploy time (catalog sync)
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX catalog_status_events_subject ON catalog_status_events (subject_kind, subject_id, id);
CREATE TRIGGER catalog_status_events_append_only BEFORE UPDATE OR DELETE ON catalog_status_events
  FOR EACH ROW EXECUTE FUNCTION append_only();

-- ---------------------------------------------------------------- services and versions v2

ALTER TABLE services ADD COLUMN category_id text REFERENCES categories (category_id);

ALTER TABLE service_versions
  ADD COLUMN schema_version text NOT NULL DEFAULT '1.0' CHECK (schema_version IN ('1.0', '2.0')),
  ADD COLUMN category_id    text REFERENCES categories (category_id),
  ADD COLUMN risk_tier      text CHECK (risk_tier IN ('low', 'supervised', 'restricted')),
  ADD COLUMN runtime_tier   text CHECK (runtime_tier IN ('external', 'managed', 'private')),
  ADD COLUMN category_source text CHECK (category_source IN ('manifest', 'v1_backfill'));
ALTER TABLE service_versions ALTER COLUMN endpoint DROP NOT NULL;
ALTER TABLE service_versions ADD CONSTRAINT service_versions_shape CHECK (
  (schema_version = '1.0' AND endpoint IS NOT NULL
     AND (category_id IS NULL) = (category_source IS NULL)
     AND (category_source IS NULL OR category_source = 'v1_backfill'))
  OR (schema_version = '2.0' AND category_id IS NOT NULL AND category_source = 'manifest'
     AND risk_tier IS NOT NULL AND runtime_tier IS NOT NULL
     AND (runtime_tier <> 'external' OR endpoint IS NOT NULL))
);
CREATE INDEX service_versions_category ON service_versions (category_id, status);

-- The manifest a version declares; a v1 backfill row knows only the profile id (v1 manifests name it, not a
-- version), so profile_version is NULL there. The composite FK is checked only when both are set.
CREATE TABLE service_version_profiles (
  service_version_id  text NOT NULL REFERENCES service_versions (id),
  profile_id          text NOT NULL,
  profile_version     text,
  profile_version_hash text CHECK (profile_version_hash ~ '^0x[0-9a-f]{64}$'),
  PRIMARY KEY (service_version_id, profile_id),
  FOREIGN KEY (profile_id, profile_version) REFERENCES profile_versions (profile_id, version),
  CHECK ((profile_version IS NULL) = (profile_version_hash IS NULL))
);
CREATE TRIGGER service_version_profiles_append_only BEFORE UPDATE OR DELETE ON service_version_profiles
  FOR EACH ROW EXECUTE FUNCTION append_only();

CREATE TABLE service_version_capabilities (
  service_version_id  text NOT NULL REFERENCES service_versions (id),
  category_id         text NOT NULL,
  capability_id       text NOT NULL,
  PRIMARY KEY (service_version_id, capability_id),
  FOREIGN KEY (category_id, capability_id) REFERENCES category_capabilities (category_id, capability_id)
);
CREATE TRIGGER service_version_capabilities_append_only BEFORE UPDATE OR DELETE ON service_version_capabilities
  FOR EACH ROW EXECUTE FUNCTION append_only();

-- The v1 trigger keeps guarding the v1 fields; the v2 fields are guarded too. A category may be filled
-- in once on a v1 row (backfill) and never changed afterwards.
CREATE OR REPLACE FUNCTION service_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'service version % is immutable', OLD.id; END IF;
  IF NEW.manifest IS DISTINCT FROM OLD.manifest OR NEW.manifest_jcs IS DISTINCT FROM OLD.manifest_jcs
     OR NEW.service_version_hash IS DISTINCT FROM OLD.service_version_hash
     OR NEW.manifest_signature IS DISTINCT FROM OLD.manifest_signature
     OR NEW.payout_address IS DISTINCT FROM OLD.payout_address
     OR NEW.price_base_units IS DISTINCT FROM OLD.price_base_units
     OR NEW.endpoint IS DISTINCT FROM OLD.endpoint OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.service_id IS DISTINCT FROM OLD.service_id OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
     OR NEW.risk_tier IS DISTINCT FROM OLD.risk_tier OR NEW.runtime_tier IS DISTINCT FROM OLD.runtime_tier
     OR (OLD.category_id IS NOT NULL AND NEW.category_id IS DISTINCT FROM OLD.category_id)
     OR (OLD.category_source IS NOT NULL AND NEW.category_source IS DISTINCT FROM OLD.category_source) THEN
    RAISE EXCEPTION 'service version % is immutable', OLD.id;
  END IF;
  RETURN NEW;
END $$;
