-- Registry snapshot for the generated capability catalog (plan Step 16). Read-only; no secrets, no
-- customer data: statuses with their evidence, published service versions, and per-category job outcomes
-- with their final transaction hashes. Run against a stack's database, e.g. for the Aevum stack:
--   docker exec -i fedora-aevum-postgres-1 psql -U fedora -At < scripts/catalog-snapshot.sql \
--     > docs/release-evidence/aevum-registry-snapshot.json
SELECT json_build_object(
  'type', 'fedora.registry-snapshot',
  'schemaVersion', '1.0',
  'takenAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
  'chainIds', (SELECT coalesce(json_agg(DISTINCT chain_id), '[]') FROM jobs),
  'categories', (SELECT coalesce(json_agg(json_build_object(
      'categoryId', category_id, 'status', status, 'evidence', status_evidence,
      'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) ORDER BY category_id), '[]')
    FROM categories),
  'profiles', (SELECT coalesce(json_agg(json_build_object(
      'profileId', profile_id, 'version', version, 'hash', profile_version_hash, 'status', status,
      'evidence', status_evidence) ORDER BY profile_id, version_major, version_minor, version_patch), '[]')
    FROM profile_versions),
  'services', (SELECT coalesce(json_agg(json_build_object(
      'categoryId', coalesce(sv.category_id, 'software.api'), 'status', sv.status,
      'schemaVersion', sv.schema_version, 'runtimeTier', sv.runtime_tier, 'operator', o.name,
      'version', sv.version, 'serviceVersionHash', sv.service_version_hash,
      'publishedAt', to_char(sv.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      ORDER BY sv.created_at, sv.id), '[]')
    FROM service_versions sv JOIN organizations o ON o.id = sv.org_id),
  'jobs', (SELECT coalesce(json_agg(json_build_object(
      'categoryId', category_id, 'status', status, 'count', n, 'lastFinalTx', last_tx,
      'lastFinalAt', last_at) ORDER BY category_id, status), '[]') FROM (
        SELECT coalesce(q.agreement->>'categoryId', 'software.api') AS category_id, j.status,
               count(*) AS n,
               (array_agg(j.final_tx ORDER BY j.final_at DESC NULLS LAST))[1] AS last_tx,
               max(j.final_at) AS last_at
          FROM jobs j JOIN quotes q ON q.id = j.quote_id
         GROUP BY 1, 2) s)
);
