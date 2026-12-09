-- Read-only, fail-closed preflight for the separately reviewed Tokyo native
-- lifecycle artifact. Run against the exact verified Tokyo project connection.
-- This does not inspect source text, Auth users, secrets or memory bodies.
BEGIN READ ONLY;
SET LOCAL statement_timeout='10s';
DO $$
DECLARE t text;
BEGIN
  IF current_setting('server_version_num')::integer<170000
     OR current_setting('server_version_num')::integer>=180000
     OR current_user<>'postgres'
     OR to_regnamespace('pandora_memory_native') IS NULL
     OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='pandora_memory_runtime'
       AND NOT rolcanlogin AND NOT rolinherit AND NOT rolbypassrls)
     OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname='pandora_memory_owner_executor')
     OR to_regclass('pandora_memory_native.memory_owner_review_bindings_v1') IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_BASELINE_MISMATCH';
  END IF;
  FOREACH t IN ARRAY ARRAY['memory_items','memory_sources','memory_capture_candidates',
    'memory_review_queue_items','memory_review_queue_decisions','memory_patches',
    'pandora_memory_record_versions','pandora_approval_audits','pandora_projects',
    'pandora_service_principals','pandora_project_grants'] LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='pandora_memory_native' AND c.relname=t AND c.relkind='r'
        AND c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner)='postgres') THEN
      RAISE EXCEPTION 'OWNER_LIFECYCLE_TABLE_BASELINE_MISMATCH: %',t;
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='pandora_memory_native'
    AND table_name IN ('memory_items','memory_review_queue_items') AND column_name='lifecycle_version')
    OR has_table_privilege('pandora_memory_runtime','pandora_memory_native.memory_items','INSERT,UPDATE,DELETE')
    OR has_table_privilege('pandora_memory_runtime','pandora_memory_native.pandora_project_grants','INSERT,UPDATE,DELETE')
    OR has_table_privilege('pandora_memory_runtime','pandora_memory_native.memory_review_queue_decisions','INSERT,UPDATE,DELETE')
    OR has_table_privilege('pandora_memory_runtime','pandora_memory_native.pandora_approval_audits','INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_PRIVILEGE_OR_VERSION_DRIFT';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pandora_memory_native.pandora_projects
    WHERE id='43f619bb-ecc2-4a9a-bd56-424325eb81ac'::uuid AND project_key='memory'
      AND memory_namespace='real_life' AND lifecycle_status='active') THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_PROJECT_BASELINE_MISMATCH';
  END IF;
END $$;
SELECT jsonb_build_object('server_version',current_setting('server_version'),
  'native_schema','pandora_memory_native','owner_binding_installed',false,
  'machine_canonical_writes',false,'migration_ready_for_separate_review',true) AS preflight;
COMMIT;
