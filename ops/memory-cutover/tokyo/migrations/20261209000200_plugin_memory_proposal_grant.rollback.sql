-- Revoke this exact grant delta only if it still equals the audited state.
-- Existing proposals/canon/receipts remain; rollback does not erase evidence.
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
BEGIN
  IF current_user<>'postgres' OR authority_ref IS NULL
     OR length(btrim(authority_ref)) NOT BETWEEN 16 AND 1024
     OR coalesce(authority_sha256,'') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_EXPLICIT_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO a FROM pandora_memory_native.memory_owner_admin_audits_v1
    WHERE operation_key='plugin-memory-propose-v1:43f619bb-ecc2-4a9a-bd56-424325eb81ac';
  IF NOT FOUND THEN RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_AUDIT_REQUIRED'; END IF;
  SELECT * INTO g FROM pandora_memory_native.pandora_project_grants
    WHERE id='13cc5399-0067-4128-ae4e-ca57bbc7e95f'::uuid FOR UPDATE;
  IF NOT FOUND OR to_jsonb(g) IS DISTINCT FROM a.after_state THEN
    RAISE EXCEPTION 'PLUGIN_MEMORY_GRANT_ROLLBACK_DRIFT' USING ERRCODE='40001';
  END IF;
  before_state:=to_jsonb(g);
  UPDATE pandora_memory_native.pandora_project_grants SET can_propose=false,
    allowed_record_types=ARRAY(SELECT jsonb_array_elements_text(a.before_state->'allowed_record_types')),
    updated_at=clock_timestamp() WHERE id=g.id RETURNING * INTO g;
  INSERT INTO pandora_memory_native.memory_owner_admin_audits_v1(operation_key,project_id,authority_ref,authority_sha256,before_state,after_state)
    VALUES('plugin-memory-propose-v1-rollback:43f619bb-ecc2-4a9a-bd56-424325eb81ac',g.project_id,
      authority_ref,authority_sha256,before_state,to_jsonb(g));
END $$;
COMMIT;
