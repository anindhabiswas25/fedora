-- Step 13 (docs/adr/015-enterprise-governance.md): tenant roles, private catalogs, tenant policies and
-- policy-gated evidence exports. Additive: existing roles, services (public by default) and rows keep
-- their meaning.

-- PRD v2 §19.1 roles, beside the existing owner/admin/member.
ALTER TABLE memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN (
  'owner', 'admin', 'member',
  'finance_approver', 'security_admin', 'operator', 'provider_manager', 'reviewer', 'auditor'));

-- Private catalog: a private service is visible only to its provider and to tenants granted access.
ALTER TABLE services ADD COLUMN visibility text NOT NULL DEFAULT 'public'
  CHECK (visibility IN ('public', 'private'));

CREATE TABLE service_access (
  service_id   text NOT NULL REFERENCES services (id),
  org_id       text NOT NULL REFERENCES organizations (id),
  granted_by   text NOT NULL REFERENCES principals (id),
  granted_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  PRIMARY KEY (service_id, org_id)
);

-- One current policy per tenant; every version is kept (append-only history).
CREATE TABLE tenant_policies (
  org_id       text PRIMARY KEY REFERENCES organizations (id),
  policy       jsonb NOT NULL,
  version      integer NOT NULL CHECK (version >= 1),
  updated_by   text NOT NULL REFERENCES principals (id),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE tenant_policy_versions (
  org_id       text NOT NULL REFERENCES organizations (id),
  version      integer NOT NULL,
  policy       jsonb NOT NULL,
  created_by   text NOT NULL REFERENCES principals (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, version)
);
CREATE TRIGGER tenant_policy_versions_append_only BEFORE UPDATE OR DELETE ON tenant_policy_versions
  FOR EACH ROW EXECUTE FUNCTION append_only();

-- Every evidence export attempt, allowed or blocked (E-03), is recorded and never changed.
CREATE TABLE evidence_exports (
  id              text PRIMARY KEY,                                     -- exp_<ulid>
  org_id          text NOT NULL REFERENCES organizations (id),
  job_row_id      text NOT NULL REFERENCES jobs (id),
  destination     text NOT NULL,
  data_class      text NOT NULL,
  decision        text NOT NULL CHECK (decision IN ('DELIVERED', 'BLOCKED', 'FAILED')),
  reason          text,
  bundle_sha256   text,
  created_by      text NOT NULL REFERENCES principals (id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER evidence_exports_append_only BEFORE UPDATE OR DELETE ON evidence_exports
  FOR EACH ROW EXECUTE FUNCTION append_only();
