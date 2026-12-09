-- SEPARATE permission decision; never apply as an implicit dependency.
-- Exact Tokyo Memory project only. Enables proposals and read of the two typed
-- classes this owner lifecycle implements. It never grants machine approval.
-- Caller must bind the actual reviewed permission decision through session
-- settings pandora.owner_authority_ref and pandora.owner_authority_sha256.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $$
DECLARE
  g pandora_memory_native.pandora_project_grants%rowtype;
  a pandora_memory_native.memory_owner_admin_audits_v1%rowtype;
  before_state jsonb;
  authority_ref text:=current_setting('pandora.owner_authority_ref',true);
  authority_sha256 text:=current_setting('pandora.owner_authority_sha256',true);
  legacy_types text[]:=ARRAY['project_identity','repository','architecture','decision','roadmap',
    'governance_rule','authentication_model','integration_state','deployment_rule',
    'branding_requirement','source_of_truth','task','risk','artifact'];
  operation_id constant text:='plugin-memory-propose-v1:43f619bb-ecc2-4a9a-bd56-424325eb81ac';
BEGIN
  IF current_user<>'postgres' OR authority_ref IS NULL
     OR length(btrim(authority_ref)) NOT BETWEEN 16 AND 1024
     OR coalesce(authority_sha256,'') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_EXPLICIT_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM pandora_memory_native.pandora_projects
    WHERE id='43f619bb-ecc2-4a9a-bd56-424325eb81ac'::uuid AND project_key='memory'
      AND memory_namespace='real_life' AND lifecycle_status='active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_PROJECT_DRIFT'; END IF;
  PERFORM 1 FROM pandora_memory_native.pandora_service_principals
    WHERE principal_key='pandora-mcpmaster-production' AND environment='production'
      AND memory_user_id='0a436417-517f-461f-819f-08f66899cdda'::uuid AND is_active
      AND allowed_namespaces=ARRAY['real_life'] AND scopes @> ARRAY['memory:read','memory:write']
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_PRINCIPAL_DRIFT'; END IF;
  SELECT * INTO g FROM pandora_memory_native.pandora_project_grants
    WHERE id='13cc5399-0067-4128-ae4e-ca57bbc7e95f'::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_BASELINE_DRIFT'; END IF;
  SELECT * INTO a FROM pandora_memory_native.memory_owner_admin_audits_v1
    WHERE memory_owner_admin_audits_v1.operation_key=operation_id;
  IF FOUND THEN
    IF a.authority_ref IS DISTINCT FROM authority_ref OR a.authority_sha256 IS DISTINCT FROM authority_sha256
       OR a.after_state IS DISTINCT FROM to_jsonb(g) THEN
      RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_REPLAY_CONFLICT' USING ERRCODE='23505';
    END IF;
    RETURN;
  END IF;
  IF g.principal_key<>'pandora-mcpmaster-production'
     OR g.project_id<>'43f619bb-ecc2-4a9a-bd56-424325eb81ac'::uuid OR g.environment<>'production'
     OR NOT g.can_read OR g.can_propose OR g.can_approve OR NOT g.is_active OR g.revoked_at IS NOT NULL
     OR g.allowed_record_types IS DISTINCT FROM legacy_types
     OR g.updated_at IS DISTINCT FROM '2026-10-01T07:09:21.89105Z'::timestamptz THEN
    RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_BASELINE_DRIFT' USING ERRCODE='40001';
  END IF;
  before_state:=to_jsonb(g);
  UPDATE pandora_memory_native.pandora_project_grants
    SET can_propose=true,allowed_record_types=legacy_types||ARRAY['fact','outcome'],updated_at=clock_timestamp()
    WHERE id=g.id RETURNING * INTO g;
  INSERT INTO pandora_memory_native.memory_owner_admin_audits_v1(operation_key,project_id,authority_ref,authority_sha256,before_state,after_state)
    VALUES(operation_id,g.project_id,authority_ref,authority_sha256,before_state,to_jsonb(g));
END $$;
COMMIT;
