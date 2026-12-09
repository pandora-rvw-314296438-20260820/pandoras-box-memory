-- Installation rollback only. Refuses to erase activated identities, receipts,
-- grant audits or any completed lifecycle transition. After first use, disable
-- the owner binding/transport and ship a forward repair; retain all history.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
LOCK TABLE pandora_memory_native.memory_owner_review_bindings_v1,
  pandora_memory_native.memory_owner_review_receipts_v1,
  pandora_memory_native.memory_owner_admin_audits_v1,
  pandora_memory_native.memory_items,
  pandora_memory_native.memory_review_queue_items IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF current_user<>'postgres'
     OR EXISTS(SELECT 1 FROM pandora_memory_native.memory_owner_review_bindings_v1)
     OR EXISTS(SELECT 1 FROM pandora_memory_native.memory_owner_review_receipts_v1)
     OR EXISTS(SELECT 1 FROM pandora_memory_native.memory_owner_admin_audits_v1)
     OR EXISTS(SELECT 1 FROM pandora_memory_native.memory_items
       WHERE lifecycle_version<>1 OR metadata->>'owner_lifecycle_contract'='plugin-owner-v1')
     OR EXISTS(SELECT 1 FROM pandora_memory_native.memory_review_queue_items WHERE lifecycle_version<>0)
     OR EXISTS(SELECT 1 FROM pg_auth_members a
       JOIN pg_roles r ON r.oid=a.roleid JOIN pg_roles m ON m.oid=a.member
       WHERE r.rolname='pandora_memory_owner_executor' AND m.rolname<>'postgres') THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_ROLLBACK_REQUIRES_UNUSED_INSTALLATION';
  END IF;
END $$;
DROP FUNCTION pandora_memory_native.memory_owner_candidate_v1(text,uuid,timestamptz,uuid,text,uuid,uuid);
DROP FUNCTION pandora_memory_native.memory_owner_review_v1(text,uuid,timestamptz,jsonb);
DROP FUNCTION pandora_memory_native.memory_owner_receipt_v1(text,uuid,timestamptz,uuid,text,text);
DROP FUNCTION pandora_memory_native.memory_owner_binding_v1(text,uuid,timestamptz,uuid,text);
DROP FUNCTION pandora_memory_native.memory_owner_snapshot_v1(uuid,uuid,text,uuid,uuid);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['memory_owner_review_receipts_v1','memory_owner_admin_audits_v1',
    'memory_review_queue_decisions','pandora_memory_record_versions','pandora_approval_audits','memory_patches'] LOOP
    EXECUTE format('DROP TRIGGER owner_lifecycle_history_immutable ON pandora_memory_native.%I',t);
    EXECUTE format('DROP TRIGGER owner_lifecycle_history_no_truncate ON pandora_memory_native.%I',t);
  END LOOP;
END $$;
DROP FUNCTION pandora_memory_native.memory_owner_history_immutable_v1();
DROP TABLE pandora_memory_native.memory_owner_review_receipts_v1;
DROP TABLE pandora_memory_native.memory_owner_review_bindings_v1;
DROP TABLE pandora_memory_native.memory_owner_admin_audits_v1;
ALTER TABLE pandora_memory_native.memory_items DROP COLUMN lifecycle_version;
ALTER TABLE pandora_memory_native.memory_review_queue_items DROP COLUMN lifecycle_version;
REVOKE USAGE ON SCHEMA pandora_memory_native FROM pandora_memory_owner_executor;
REVOKE pandora_memory_owner_executor FROM postgres;
DROP ROLE pandora_memory_owner_executor;
COMMIT;
