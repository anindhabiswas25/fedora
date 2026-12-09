-- Org-scoped, newest-first list endpoints (GET /v1/principals, /v2/schedules, /v2/workflows,
-- /v2/workflow-runs, /v2/leases). Additive: indexes only. Mandates, quotes and services already have
-- UNIQUE (org_id, id).

CREATE INDEX principals_org_list ON principals (org_id, id) WHERE kind = 'service';
CREATE INDEX schedules_org_list ON schedules (org_id, id);
CREATE INDEX workflows_org_list ON workflows (org_id, id);
CREATE INDEX workflow_runs_org_list ON workflow_runs (org_id, id);
CREATE INDEX leases_provider_list ON leases (provider_org_id, id);
CREATE INDEX leases_buyer_list ON leases (buyer_org_id, id);
