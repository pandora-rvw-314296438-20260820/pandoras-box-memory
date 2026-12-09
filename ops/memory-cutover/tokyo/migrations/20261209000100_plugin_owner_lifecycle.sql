-- Source-only candidate. Apply only to the verified Tokyo native Memory schema.
-- This creates no human binding, grants no machine approval, and promotes no row.
-- The separately authenticated owner transport must set the dedicated executor
-- role only after verifying the exact bound Supabase human issuer/subject.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF current_user<>'postgres'
     OR to_regclass('pandora_memory_native.memory_items') IS NULL
     OR to_regclass('pandora_memory_native.memory_review_queue_items') IS NULL
     OR to_regclass('pandora_memory_native.pandora_project_grants') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='pandora_memory_runtime')
     OR to_regclass('pandora_memory_native.memory_owner_review_bindings_v1') IS NOT NULL THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_BASELINE_MISMATCH';
  END IF;
  IF has_table_privilege('pandora_memory_runtime','pandora_memory_native.memory_items','INSERT')
     OR has_table_privilege('pandora_memory_runtime','pandora_memory_native.memory_items','DELETE')
     OR has_table_privilege('pandora_memory_runtime','pandora_memory_native.memory_items','UPDATE')
     OR has_table_privilege('pandora_memory_runtime','pandora_memory_native.pandora_project_grants','UPDATE') THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_RUNTIME_PRIVILEGE_DRIFT';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='pandora_memory_owner_executor') THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_EXECUTOR_ALREADY_EXISTS';
  END IF;
END $$;

CREATE ROLE pandora_memory_owner_executor NOLOGIN NOINHERIT NOBYPASSRLS;
GRANT pandora_memory_owner_executor TO postgres;
GRANT USAGE ON SCHEMA pandora_memory_native TO pandora_memory_owner_executor;

ALTER TABLE pandora_memory_native.memory_items
  ADD COLUMN lifecycle_version integer NOT NULL DEFAULT 1
    CHECK (lifecycle_version > 0);
ALTER TABLE pandora_memory_native.memory_review_queue_items
  ADD COLUMN lifecycle_version integer NOT NULL DEFAULT 0
    CHECK (lifecycle_version >= 0);

CREATE TABLE pandora_memory_native.memory_owner_review_bindings_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_issuer text NOT NULL CHECK (auth_issuer ~ '^https://[a-z]{20}\.supabase\.co/auth/v1$'),
  auth_subject uuid NOT NULL,
  memory_user_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES pandora_memory_native.pandora_projects(id),
  namespace text NOT NULL CHECK (namespace IN ('real_life','au')),
  allowed_record_types text[] NOT NULL CHECK (
    cardinality(allowed_record_types)>0 AND allowed_record_types <@ ARRAY['fact','outcome']::text[]),
  is_active boolean NOT NULL DEFAULT false,
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL,
  authority_ref text NOT NULL CHECK (length(btrim(authority_ref)) BETWEEN 16 AND 1024),
  authority_sha256 text NOT NULL CHECK (authority_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (auth_issuer,auth_subject,project_id,namespace)
);
COMMENT ON TABLE pandora_memory_native.memory_owner_review_bindings_v1 IS
  'Empty at installation. A separately reviewed exact human Auth binding is required; a workload or plan approval is not a human review identity.';

CREATE TABLE pandora_memory_native.memory_owner_review_receipts_v1 (
  id uuid PRIMARY KEY,
  binding_id uuid NOT NULL REFERENCES pandora_memory_native.memory_owner_review_bindings_v1(id),
  project_id uuid NOT NULL,
  namespace text NOT NULL,
  memory_user_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{16,160}$'),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  candidate_id uuid NOT NULL,
  review_item_id uuid NOT NULL,
  review_from_version integer NOT NULL,
  review_decision_id uuid NOT NULL,
  memory_item_id uuid,
  action text NOT NULL CHECK (action IN ('approve','reject','needs_clarification')),
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object' AND octet_length(result::text)<=16384),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (binding_id,idempotency_key),
  UNIQUE (review_item_id,review_from_version)
);

CREATE TABLE pandora_memory_native.memory_owner_admin_audits_v1 (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_key text NOT NULL UNIQUE,
  project_id uuid NOT NULL,
  authority_ref text NOT NULL CHECK (length(btrim(authority_ref)) BETWEEN 16 AND 1024),
  authority_sha256 text NOT NULL CHECK (authority_sha256 ~ '^[0-9a-f]{64}$'),
  before_state jsonb NOT NULL,
  after_state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE pandora_memory_native.memory_owner_review_bindings_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE pandora_memory_native.memory_owner_review_bindings_v1 FORCE ROW LEVEL SECURITY;
ALTER TABLE pandora_memory_native.memory_owner_review_receipts_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE pandora_memory_native.memory_owner_review_receipts_v1 FORCE ROW LEVEL SECURITY;
ALTER TABLE pandora_memory_native.memory_owner_admin_audits_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE pandora_memory_native.memory_owner_admin_audits_v1 FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE pandora_memory_native.memory_owner_review_bindings_v1,
  pandora_memory_native.memory_owner_review_receipts_v1,
  pandora_memory_native.memory_owner_admin_audits_v1
  FROM PUBLIC,anon,authenticated,service_role,pandora_memory_runtime,pandora_memory_owner_executor;

CREATE FUNCTION pandora_memory_native.memory_owner_history_immutable_v1()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  RAISE EXCEPTION 'OWNER_LIFECYCLE_HISTORY_IMMUTABLE' USING ERRCODE='55000';
END $$;
REVOKE ALL ON FUNCTION pandora_memory_native.memory_owner_history_immutable_v1()
  FROM PUBLIC,anon,authenticated,service_role,pandora_memory_runtime,pandora_memory_owner_executor;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'memory_owner_review_receipts_v1','memory_owner_admin_audits_v1',
    'memory_review_queue_decisions','pandora_memory_record_versions',
    'pandora_approval_audits','memory_patches'
  ] LOOP
    EXECUTE format('CREATE TRIGGER owner_lifecycle_history_immutable BEFORE UPDATE OR DELETE ON pandora_memory_native.%I FOR EACH ROW EXECUTE FUNCTION pandora_memory_native.memory_owner_history_immutable_v1()',table_name);
    EXECUTE format('CREATE TRIGGER owner_lifecycle_history_no_truncate BEFORE TRUNCATE ON pandora_memory_native.%I FOR EACH STATEMENT EXECUTE FUNCTION pandora_memory_native.memory_owner_history_immutable_v1()',table_name);
  END LOOP;
END $$;

-- Internal helper: identity is an assertion from the separately authenticated
-- owner transport, not an arbitrary caller claim. Only its restricted executor
-- can enter the public functions below; no binding is installed here.
CREATE FUNCTION pandora_memory_native.memory_owner_binding_v1(
  p_auth_issuer text,p_auth_subject uuid,p_verified_at timestamptz,
  p_project_id uuid,p_namespace text
) RETURNS pandora_memory_native.memory_owner_review_bindings_v1
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE binding pandora_memory_native.memory_owner_review_bindings_v1%rowtype;
BEGIN
  IF current_setting('role',true) IS DISTINCT FROM 'pandora_memory_owner_executor'
     OR p_auth_issuer IS NULL OR p_auth_subject IS NULL OR p_project_id IS NULL
     OR p_namespace IS NULL OR p_namespace NOT IN ('real_life','au')
     OR p_verified_at IS NULL OR p_verified_at<clock_timestamp()-interval '5 minutes'
     OR p_verified_at>clock_timestamp()+interval '1 minute' THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_IDENTITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO binding FROM pandora_memory_native.memory_owner_review_bindings_v1
    WHERE auth_issuer=p_auth_issuer AND auth_subject=p_auth_subject
      AND project_id=p_project_id AND namespace=p_namespace
      AND is_active AND revoked_at IS NULL AND expires_at>clock_timestamp()
    FOR SHARE;
  IF NOT FOUND OR binding.expires_at<=clock_timestamp()
     OR p_verified_at<clock_timestamp()-interval '5 minutes' THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_OWNER_NOT_BOUND' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM pandora_memory_native.pandora_projects
    WHERE id=p_project_id AND memory_namespace=p_namespace AND lifecycle_status='active'
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_PROJECT_DENIED' USING ERRCODE='42501';
  END IF;
  RETURN binding;
END $$;

-- The database hashes the persisted review material. Client JSON ordering is
-- irrelevant: the owner approves this returned hash, not a reconstructed hash.
CREATE FUNCTION pandora_memory_native.memory_owner_snapshot_v1(
  p_user_id uuid,p_project_id uuid,p_namespace text,p_candidate_id uuid,p_review_item_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  c pandora_memory_native.memory_capture_candidates%rowtype;
  r pandora_memory_native.memory_review_queue_items%rowtype;
  body jsonb;
  field text;
BEGIN
  SELECT * INTO c FROM pandora_memory_native.memory_capture_candidates
    WHERE id=p_candidate_id AND user_id=p_user_id AND namespace=p_namespace
      AND source='pandora-post-task';
  SELECT * INTO r FROM pandora_memory_native.memory_review_queue_items
    WHERE id=p_review_item_id AND user_id=p_user_id AND namespace=p_namespace
      AND candidate_type='pandora_outcome';
  IF c.id IS NULL OR r.id IS NULL OR c.raw_excerpt IS NOT NULL
     OR c.metadata->>'project_id' IS DISTINCT FROM p_project_id::text
     OR r.source_metadata->>'projectId' IS DISTINCT FROM p_project_id::text
     OR c.metadata->>'project_key' IS DISTINCT FROM r.source_metadata->>'projectKey'
     OR coalesce(c.metadata->>'project_key','') !~ '^[a-z0-9][a-z0-9._-]{1,95}$'
     OR NOT EXISTS (SELECT 1 FROM pandora_memory_native.pandora_projects p
       WHERE p.id=p_project_id AND p.project_key=c.metadata->>'project_key'
         AND p.memory_namespace=p_namespace AND p.lifecycle_status='active')
     OR r.audit_metadata->>'candidateId' IS DISTINCT FROM c.id::text
     OR r.evidence_snapshot->>'candidateId' IS DISTINCT FROM c.id::text
     OR c.source_ref IS DISTINCT FROM r.source_ref
     OR r.source_metadata->>'sourceRef' IS DISTINCT FROM c.source_ref
     OR r.evidence_snapshot->>'sourceRef' IS DISTINCT FROM c.source_ref
     OR r.source_metadata->>'source' IS DISTINCT FROM 'pandora-post-task'
     OR c.metadata->>'intake_kind' IS DISTINCT FROM 'pandora_evidence_candidate_v1'
     OR r.evidence_snapshot->>'intakeKind' IS DISTINCT FROM 'pandora_evidence_candidate_v1'
     OR r.evidence_snapshot->>'hasEvidence' IS DISTINCT FROM 'true'
     OR r.evidence_snapshot->'evidenceRefs' IS DISTINCT FROM c.metadata->'evidence_refs'
     OR r.evidence_snapshot->'provenance' IS DISTINCT FROM c.metadata->'provenance'
     OR r.evidence_snapshot->'claim' IS DISTINCT FROM c.metadata->'claim'
     OR r.evidence_snapshot->'proofStage' IS DISTINCT FROM c.metadata->'proof_stage'
     OR r.evidence_snapshot->'evidenceKind' IS DISTINCT FROM c.metadata->'evidence_kind'
     OR r.source_metadata->'proofStage' IS DISTINCT FROM c.metadata->'proof_stage'
     OR r.source_metadata->'evidenceKind' IS DISTINCT FROM c.metadata->'evidence_kind'
     OR c.summary IS DISTINCT FROM r.normalized_text
     OR c.redacted_excerpt IS DISTINCT FROM c.summary
     OR c.metadata->>'privacy_scan_passed' IS DISTINCT FROM 'true'
     OR c.metadata->>'privacy_scan_version' IS DISTINCT FROM 'evidence_privacy_v3'
     OR c.metadata->>'fingerprint' IS DISTINCT FROM r.fingerprint
     OR c.metadata->>'fingerprint' IS DISTINCT FROM r.request_hash
     OR c.metadata->>'fingerprint' IS DISTINCT FROM r.audit_metadata->>'fingerprint'
     OR c.metadata->>'idempotency_key' IS DISTINCT FROM r.audit_metadata->>'idempotencyKey'
     OR coalesce(c.metadata->>'idempotency_key','') !~ '^[A-Za-z0-9._:-]{16,160}$'
     OR c.source_ref IS DISTINCT FROM 'pandora-evidence:'||p_project_id::text||':'||(c.metadata->>'idempotency_key')
     OR coalesce(r.fingerprint,'') !~ '^[0-9a-f]{64}$'
     OR NOT r.append_only OR r.proposed_operation IS DISTINCT FROM 'append'
     OR c.requires_review IS DISTINCT FROM true OR r.requires_review IS DISTINCT FROM true
     OR c.sensitivity IS DISTINCT FROM 'low'
     OR r.namespace_snapshot->>'sourceNamespace' IS DISTINCT FROM p_namespace
     OR r.namespace_snapshot->>'targetNamespace' IS DISTINCT FROM p_namespace
     OR r.namespace_snapshot->>'namespaceMatch' IS DISTINCT FROM 'true'
     OR r.sensitivity_snapshot->>'classification' IS DISTINCT FROM 'low'
     OR r.sensitivity_snapshot->>'containsSecrets' IS DISTINCT FROM 'false'
     OR r.sensitivity_snapshot->>'containsPersonalData' IS DISTINCT FROM 'false'
     OR r.sensitivity_snapshot->>'containsRawArguments' IS DISTINCT FROM 'false'
     OR r.sensitivity_snapshot->>'containsRawResults' IS DISTINCT FROM 'false'
     OR r.sensitivity_snapshot->>'containsRawErrors' IS DISTINCT FROM 'false'
     OR c.title IS NULL OR length(btrim(c.title)) NOT BETWEEN 1 AND 200
     OR c.summary IS NULL OR length(btrim(c.summary)) NOT BETWEEN 1 AND 1800
     OR jsonb_typeof(c.metadata->'claim') IS DISTINCT FROM 'string'
     OR length(btrim(coalesce(c.metadata->>'claim',''))) NOT BETWEEN 1 AND 1000
     OR jsonb_typeof(c.metadata->'provenance') IS DISTINCT FROM 'object'
     OR jsonb_typeof(c.metadata->'evidence_refs') IS DISTINCT FROM 'array'
     OR jsonb_array_length(c.metadata->'evidence_refs') NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_CANDIDATE_LINEAGE_INVALID' USING ERRCODE='22023';
  END IF;
  FOREACH field IN ARRAY ARRAY['correction_of','correction_expected_content_hash','correction_expected_version'] LOOP
    IF c.metadata->field IS DISTINCT FROM r.source_metadata->field
       OR c.metadata->field IS DISTINCT FROM r.audit_metadata->field THEN
      RAISE EXCEPTION 'OWNER_LIFECYCLE_CORRECTION_LINEAGE_INVALID' USING ERRCODE='22023';
    END IF;
  END LOOP;
  IF (c.metadata ? 'correction_of') IS DISTINCT FROM (c.metadata ? 'correction_expected_content_hash')
     OR (c.metadata ? 'correction_of') IS DISTINCT FROM (c.metadata ? 'correction_expected_version') THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_CORRECTION_LINEAGE_INVALID' USING ERRCODE='22023';
  END IF;
  body:=jsonb_build_object(
    'candidate_id',c.id,'review_item_id',r.id,'memory_user_id',p_user_id,
    'project_id',p_project_id,'project_key',c.metadata->>'project_key','namespace',p_namespace,
    'title',c.title,'summary',c.summary,'source_ref',c.source_ref,'fingerprint',r.fingerprint,
    'claim',c.metadata->'claim','proof_stage',c.metadata->'proof_stage',
    'evidence_kind',c.metadata->'evidence_kind','evidence_refs',c.metadata->'evidence_refs',
    'provenance',c.metadata->'provenance','candidate_metadata',c.metadata,
    'review_evidence',r.evidence_snapshot,'review_source',r.source_metadata,
    'review_status',r.status,'review_version',r.lifecycle_version,
    'candidate_status',c.status,'requires_review',r.requires_review,
    'correction_of',c.metadata->'correction_of',
    'correction_expected_content_hash',c.metadata->'correction_expected_content_hash',
    'correction_expected_version',c.metadata->'correction_expected_version'
  );
  IF octet_length(body::text)>32768 THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_SNAPSHOT_TOO_LARGE' USING ERRCODE='22023';
  END IF;
  RETURN body||jsonb_build_object('snapshot_sha256',encode(extensions.digest(convert_to(body::text,'UTF8'),'sha256'),'hex'));
END $$;

CREATE FUNCTION pandora_memory_native.memory_owner_candidate_v1(
  p_auth_issuer text,p_auth_subject uuid,p_verified_at timestamptz,
  p_project_id uuid,p_namespace text,p_candidate_id uuid,p_review_item_id uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE binding pandora_memory_native.memory_owner_review_bindings_v1%rowtype;
BEGIN
  binding:=pandora_memory_native.memory_owner_binding_v1(p_auth_issuer,p_auth_subject,p_verified_at,p_project_id,p_namespace);
  RETURN pandora_memory_native.memory_owner_snapshot_v1(binding.memory_user_id,p_project_id,p_namespace,p_candidate_id,p_review_item_id);
END $$;

CREATE FUNCTION pandora_memory_native.memory_owner_review_v1(
  p_auth_issuer text,p_auth_subject uuid,p_verified_at timestamptz,p_request jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
#variable_conflict use_variable
DECLARE
  binding pandora_memory_native.memory_owner_review_bindings_v1%rowtype;
  c pandora_memory_native.memory_capture_candidates%rowtype;
  r pandora_memory_native.memory_review_queue_items%rowtype;
  old_item pandora_memory_native.memory_items%rowtype;
  new_item pandora_memory_native.memory_items%rowtype;
  grant_row pandora_memory_native.pandora_project_grants%rowtype;
  prior pandora_memory_native.memory_owner_review_receipts_v1%rowtype;
  snapshot jsonb;
  request_hash text;
  receipt_id uuid:=gen_random_uuid();
  decision_id uuid:=gen_random_uuid();
  item_id uuid;
  project_id uuid;
  candidate_id uuid;
  review_id uuid;
  target_id uuid;
  namespace text;
  action text;
  next_status text;
  key text;
  reason text;
  record_type text;
  actor text;
  authority_kind text;
  semantic_source text;
  confidence numeric;
  expected_version integer;
  target_version integer;
  old_version integer;
  now_at timestamptz:=clock_timestamp();
  observed_at timestamptz;
  provenance jsonb;
  content jsonb;
  content_hash text;
  result jsonb;
  correlation text;
  required_ref_types text[];
  evidence_ref jsonb;
BEGIN
  IF jsonb_typeof(p_request) IS DISTINCT FROM 'object'
     OR octet_length(p_request::text)>8192
     OR NOT (p_request ?& ARRAY['project_id','namespace','candidate_id','review_item_id','expected_fingerprint','expected_snapshot_sha256','expected_review_version','action','idempotency_key','reason'])
     OR p_request-ARRAY['project_id','namespace','candidate_id','review_item_id','expected_fingerprint','expected_snapshot_sha256','expected_review_version','action','idempotency_key','reason','record_type','confidence'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_REQUEST_INVALID' USING ERRCODE='22023';
  END IF;
  BEGIN
    project_id:=(p_request->>'project_id')::uuid;
    candidate_id:=(p_request->>'candidate_id')::uuid;
    review_id:=(p_request->>'review_item_id')::uuid;
    expected_version:=(p_request->>'expected_review_version')::integer;
    confidence:=(p_request->>'confidence')::numeric;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_REQUEST_INVALID' USING ERRCODE='22023';
  END;
  namespace:=p_request->>'namespace'; action:=p_request->>'action';
  key:=p_request->>'idempotency_key'; reason:=btrim(p_request->>'reason');
  record_type:=p_request->>'record_type';
  IF project_id IS NULL OR candidate_id IS NULL OR review_id IS NULL
     OR expected_version IS NULL OR expected_version<0
     OR jsonb_typeof(p_request->'expected_review_version') IS DISTINCT FROM 'number'
     OR action IS NULL OR action NOT IN ('approve','reject','needs_clarification')
     OR key IS NULL OR key !~ '^[A-Za-z0-9._:-]{16,160}$'
     OR reason IS NULL OR length(reason) NOT BETWEEN 8 AND 2000
     OR coalesce(p_request->>'expected_fingerprint','') !~ '^[0-9a-f]{64}$'
     OR coalesce(p_request->>'expected_snapshot_sha256','') !~ '^[0-9a-f]{64}$'
     OR (action='approve' AND (record_type IS NULL OR record_type NOT IN ('fact','outcome')
       OR confidence IS NULL OR confidence<0 OR confidence>1
       OR jsonb_typeof(p_request->'confidence') IS DISTINCT FROM 'number'))
     OR (action<>'approve' AND (p_request ? 'record_type' OR p_request ? 'confidence')) THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_REQUEST_INVALID' USING ERRCODE='22023';
  END IF;
  binding:=pandora_memory_native.memory_owner_binding_v1(p_auth_issuer,p_auth_subject,p_verified_at,project_id,namespace);
  IF action='approve' AND NOT record_type=ANY(binding.allowed_record_types) THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_CLASS_DENIED' USING ERRCODE='42501';
  END IF;
  -- Independent explicit owner identity; the workload never receives approval.
  actor:='supabase-user:'||p_auth_subject::text||'@'||p_auth_issuer;
  request_hash:=encode(extensions.digest(convert_to(jsonb_build_object('binding_id',binding.id,'request',p_request)::text,'UTF8'),'sha256'),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended(binding.id::text||':'||key,0));
  SELECT * INTO prior FROM pandora_memory_native.memory_owner_review_receipts_v1
    WHERE binding_id=binding.id AND idempotency_key=key;
  IF FOUND THEN
    IF prior.request_sha256 IS DISTINCT FROM request_hash THEN
      RAISE EXCEPTION 'OWNER_LIFECYCLE_IDEMPOTENCY_CONFLICT' USING ERRCODE='23505';
    END IF;
    RETURN prior.result||jsonb_build_object('idempotent_replay',true);
  END IF;
  -- Locks use one order for every review: principal/grant, candidate, queue,
  -- then the single correction target. Revocation cannot race a committed review.
  PERFORM 1 FROM pandora_memory_native.pandora_service_principals
    WHERE principal_key='pandora-mcpmaster-production' AND is_active
      AND memory_user_id=binding.memory_user_id AND environment='production'
      AND namespace=ANY(allowed_namespaces) AND 'memory:write'=ANY(scopes)
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OWNER_LIFECYCLE_PROPOSER_DENIED' USING ERRCODE='42501'; END IF;
  SELECT * INTO grant_row FROM pandora_memory_native.pandora_project_grants g
    WHERE g.principal_key='pandora-mcpmaster-production' AND g.project_id=project_id
      AND g.environment='production' AND g.is_active AND g.revoked_at IS NULL
      AND g.can_propose AND NOT g.can_approve
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OWNER_LIFECYCLE_PROPOSER_DENIED' USING ERRCODE='42501'; END IF;
  SELECT * INTO c FROM pandora_memory_native.memory_capture_candidates
    WHERE id=candidate_id AND user_id=binding.memory_user_id AND memory_capture_candidates.namespace=namespace
    FOR UPDATE;
  SELECT * INTO r FROM pandora_memory_native.memory_review_queue_items
    WHERE id=review_id AND user_id=binding.memory_user_id AND memory_review_queue_items.namespace=namespace
    FOR UPDATE;
  IF c.id IS NULL OR r.id IS NULL THEN RAISE EXCEPTION 'OWNER_LIFECYCLE_CANDIDATE_DENIED' USING ERRCODE='42501'; END IF;
  snapshot:=pandora_memory_native.memory_owner_snapshot_v1(binding.memory_user_id,project_id,namespace,candidate_id,review_id);
  IF r.lifecycle_version IS DISTINCT FROM expected_version
     OR snapshot->>'snapshot_sha256' IS DISTINCT FROM p_request->>'expected_snapshot_sha256'
     OR r.fingerprint IS DISTINCT FROM p_request->>'expected_fingerprint' THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_STALE_REVIEW' USING ERRCODE='40001';
  END IF;
  IF r.status NOT IN ('pending_review','needs_clarification') OR NOT r.requires_review
     OR c.status IS DISTINCT FROM 'pending' OR c.requires_review IS DISTINCT FROM true
     OR r.persisted_at IS NOT NULL OR r.persistence_status='persisted' THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_REVIEW_CLOSED' USING ERRCODE='55000';
  END IF;
  now_at:=clock_timestamp();
  IF binding.expires_at<=now_at OR p_verified_at<now_at-interval '5 minutes' THEN
    RAISE EXCEPTION 'OWNER_LIFECYCLE_IDENTITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  correlation:='plugin-owner:'||receipt_id::text;
  next_status:=CASE action WHEN 'approve' THEN 'approved_for_append' WHEN 'reject' THEN 'rejected' ELSE 'needs_clarification' END;

  IF action='approve' THEN
    IF NOT grant_row.can_read OR NOT record_type=ANY(grant_row.allowed_record_types) THEN
      RAISE EXCEPTION 'OWNER_LIFECYCLE_CLASS_DENIED' USING ERRCODE='42501';
    END IF;
    required_ref_types:=CASE c.metadata->>'evidence_kind'
      WHEN 'owner_instruction' THEN ARRAY['user_instruction']
      WHEN 'verified_build' THEN ARRAY['build_job','project_version','verification_run']
      WHEN 'verified_preview' THEN ARRAY['project_version','preview_deployment','verification_run']
      WHEN 'verified_publish' THEN ARRAY['project_version','production_deployment','verification_run']
      WHEN 'verified_repair' THEN ARRAY['repair_attempt','project_version','verification_run']
      WHEN 'repeated_failure' THEN ARRAY['failure_fingerprint','failure_run'] END;
    IF required_ref_types IS NULL OR NOT required_ref_types <@ ARRAY(
        SELECT value->>'type' FROM jsonb_array_elements(c.metadata->'evidence_refs')) THEN
      RAISE EXCEPTION 'OWNER_LIFECYCLE_EVIDENCE_INVALID' USING ERRCODE='22023';
    END IF;
    FOR evidence_ref IN SELECT value FROM jsonb_array_elements(c.metadata->'evidence_refs') LOOP
      IF jsonb_typeof(evidence_ref) IS DISTINCT FROM 'object'
         OR evidence_ref-ARRAY['type','ref','sha256','artifact_class','observed_at']<>'{}'::jsonb
         OR jsonb_typeof(evidence_ref->'type') IS DISTINCT FROM 'string'
         OR length(btrim(coalesce(evidence_ref->>'type',''))) NOT BETWEEN 1 AND 64
         OR jsonb_typeof(evidence_ref->'ref') IS DISTINCT FROM 'string'
         OR length(btrim(coalesce(evidence_ref->>'ref',''))) NOT BETWEEN 1 AND 512
         OR (evidence_ref ? 'sha256' AND coalesce(evidence_ref->>'sha256','') !~ '^[0-9a-f]{64}$') THEN
        RAISE EXCEPTION 'OWNER_LIFECYCLE_EVIDENCE_INVALID' USING ERRCODE='22023';
      END IF;
    END LOOP;
    IF c.metadata->>'evidence_kind' NOT IN ('owner_instruction','repeated_failure')
       AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(c.metadata->'evidence_refs') ref
         WHERE coalesce(ref->>'sha256','') ~ '^[0-9a-f]{64}$') THEN
      RAISE EXCEPTION 'OWNER_LIFECYCLE_EVIDENCE_INVALID' USING ERRCODE='22023';
    END IF;
    IF c.metadata->>'evidence_kind'='owner_instruction' THEN
      IF record_type<>'fact' OR coalesce(c.metadata->>'proof_stage','')<>'documented'
         OR c.metadata#>>'{provenance,source_type}' IS DISTINCT FROM 'user_instruction' THEN
        RAISE EXCEPTION 'OWNER_LIFECYCLE_AUTHORITY_INVALID' USING ERRCODE='22023';
      END IF;
      authority_kind:='owner_statement'; semantic_source:='owner_decision';
    ELSE
      IF coalesce(c.metadata->>'evidence_kind','') NOT IN ('verified_build','verified_preview','verified_publish','verified_repair','repeated_failure')
         OR coalesce(c.metadata->>'proof_stage','') NOT IN ('tested','deployed','production_verified')
         OR (c.metadata->>'evidence_kind'='verified_preview' AND c.metadata->>'proof_stage'='tested')
         OR (c.metadata->>'evidence_kind'='verified_publish' AND c.metadata->>'proof_stage'<>'production_verified') THEN
        RAISE EXCEPTION 'OWNER_LIFECYCLE_AUTHORITY_INVALID' USING ERRCODE='22023';
      END IF;
      authority_kind:='verified_evidence'; semantic_source:='observation';
    END IF;
    BEGIN observed_at:=(c.metadata#>>'{provenance,observed_at}')::timestamptz;
    EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'OWNER_LIFECYCLE_PROVENANCE_INVALID' USING ERRCODE='22023'; END;
    IF observed_at IS NULL OR observed_at>now_at+interval '1 minute'
       OR length(btrim(coalesce(c.metadata#>>'{provenance,source_type}',''))) NOT BETWEEN 1 AND 64
       OR length(btrim(coalesce(c.metadata#>>'{provenance,source_locator}',''))) NOT BETWEEN 1 AND 512 THEN
      RAISE EXCEPTION 'OWNER_LIFECYCLE_PROVENANCE_INVALID' USING ERRCODE='22023';
    END IF;
    IF c.metadata ? 'correction_of' THEN
      BEGIN
        target_id:=(c.metadata->>'correction_of')::uuid;
        target_version:=(c.metadata->>'correction_expected_version')::integer;
      EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
        RAISE EXCEPTION 'OWNER_LIFECYCLE_CORRECTION_INVALID' USING ERRCODE='22023';
      END;
      IF target_id IS NULL OR target_version IS NULL OR target_version<1
         OR jsonb_typeof(c.metadata->'correction_expected_version') IS DISTINCT FROM 'number'
         OR coalesce(c.metadata->>'correction_expected_content_hash','') !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'OWNER_LIFECYCLE_CORRECTION_INVALID' USING ERRCODE='22023';
      END IF;
      SELECT * INTO old_item FROM pandora_memory_native.memory_items m
        WHERE m.id=target_id AND m.user_id=binding.memory_user_id
          AND m.project_id=project_id AND m.namespace::text=namespace FOR UPDATE;
      IF NOT FOUND OR NOT old_item.is_active OR length(btrim(coalesce(old_item.approved_by,'')))=0
         OR old_item.approved_at IS NULL OR old_item.revoked_at IS NOT NULL
         OR old_item.superseded_at IS NOT NULL OR old_item.superseded_by IS NOT NULL
         OR old_item.canon_status::text NOT IN ('hard_canon','soft_canon')
         OR old_item.record_type IS NULL OR NOT old_item.record_type=ANY(grant_row.allowed_record_types)
         OR NOT old_item.record_type=ANY(binding.allowed_record_types)
         OR old_item.content_hash IS DISTINCT FROM c.metadata->>'correction_expected_content_hash'
         OR old_item.lifecycle_version IS DISTINCT FROM target_version THEN
        RAISE EXCEPTION 'OWNER_LIFECYCLE_CORRECTION_STALE_OR_DENIED' USING ERRCODE='40001';
      END IF;
    END IF;
    item_id:=gen_random_uuid();
    provenance:=jsonb_build_object('sourceType',c.metadata#>>'{provenance,source_type}',
      'sourceLocator',c.metadata#>>'{provenance,source_locator}','observedAt',observed_at,
      'semanticSource',semantic_source,'candidateFingerprint',r.fingerprint,
      'ownerReviewReceiptId',receipt_id,'sourceSha',c.metadata#>>'{provenance,source_sha}');
    content:=jsonb_build_object('project_id',project_id,'namespace',namespace,'record_type',record_type,
      'title',c.title,'body',r.normalized_text,'authority_kind',authority_kind,
      'authority_ref',c.metadata#>>'{provenance,source_locator}',
      'provenance',provenance,'evidence_refs',c.metadata->'evidence_refs',
      'observed_at',observed_at,'correction_of',target_id);
    content_hash:=encode(extensions.digest(convert_to(content::text,'UTF8'),'sha256'),'hex');
    INSERT INTO pandora_memory_native.memory_items (
      id,user_id,namespace,memory_type,title,body,strength,confidence,canon_status,source_summary,metadata,is_active,
      created_at,updated_at,project_id,record_type,content_hash,idempotency_key,ingestion_version,
      source_type,source_url,source_commit_sha,effective_at,created_by,approved_by,approved_at,correlation_id,
      knowledge_schema_version,authority_kind,authority_ref,provenance,evidence_refs,observed_at,promotion_basis,
      correction_of,confidence_basis,lifecycle_version
    ) VALUES (
      item_id,binding.memory_user_id,namespace::pandora_memory_native.pandora_namespace,'business_fact',c.title,r.normalized_text,'high',confidence,'hard_canon',r.source_ref,
      jsonb_build_object('owner_lifecycle_contract','plugin-owner-v1','reviewItemId',r.id,'candidateId',c.id,'reviewDecisionId',decision_id,'ownerReviewReceiptId',receipt_id,'proofStage',c.metadata->'proof_stage','evidenceKind',c.metadata->'evidence_kind'),true,
      now_at,now_at,project_id,record_type,content_hash,'plugin-owner:'||receipt_id::text,1,
      c.metadata#>>'{provenance,source_type}',c.metadata#>>'{provenance,source_locator}',c.metadata#>>'{provenance,source_sha}',observed_at,
      'workload:pandora-mcpmaster-production',actor,now_at,correlation,'m5.v1',authority_kind,c.metadata#>>'{provenance,source_locator}',
      provenance,c.metadata->'evidence_refs',observed_at,reason,target_id,'Explicit owner review of bound evidence; confidence grants no authority.',1
    ) RETURNING * INTO new_item;
    INSERT INTO pandora_memory_native.memory_sources(id,user_id,namespace,memory_item_id,source_type,source_ref,excerpt,confidence,metadata,created_at)
      VALUES(gen_random_uuid(),binding.memory_user_id,namespace::pandora_memory_native.pandora_namespace,item_id,
        CASE WHEN semantic_source='owner_decision' THEN 'user_statement' ELSE 'other' END::pandora_memory_native.evidence_source_type,
        c.metadata#>>'{provenance,source_locator}',NULL,confidence,
        jsonb_build_object('candidateId',c.id,'reviewItemId',r.id,'ownerReviewReceiptId',receipt_id,'evidenceRefs',c.metadata->'evidence_refs'),now_at);
    INSERT INTO pandora_memory_native.pandora_memory_record_versions(id,memory_item_id,version,title,body,canon_status,content_hash,changed_by,change_reason,correlation_id,created_at)
      VALUES(gen_random_uuid(),item_id,1,c.title,r.normalized_text,'hard_canon',content_hash,actor,reason,correlation,now_at);
    INSERT INTO pandora_memory_native.memory_patches(id,user_id,namespace,memory_item_id,patch_type,reason,before_snapshot,after_snapshot,metadata,created_at)
      VALUES(gen_random_uuid(),binding.memory_user_id,namespace::pandora_memory_native.pandora_namespace,item_id,'append',reason,NULL,to_jsonb(new_item),jsonb_build_object('ownerReviewReceiptId',receipt_id),now_at);
    IF target_id IS NOT NULL THEN
      SELECT coalesce(max(version),0)+1 INTO old_version FROM pandora_memory_native.pandora_memory_record_versions WHERE memory_item_id=target_id;
      INSERT INTO pandora_memory_native.pandora_memory_record_versions(id,memory_item_id,version,title,body,canon_status,content_hash,changed_by,change_reason,correlation_id,created_at)
        VALUES(gen_random_uuid(),target_id,old_version,old_item.title,old_item.body,old_item.canon_status::text,old_item.content_hash,actor,'Predecessor snapshot before explicit correction: '||reason,correlation,now_at);
      UPDATE pandora_memory_native.memory_items SET superseded_by=item_id,superseded_at=now_at,
        supersession_reason=reason,updated_at=now_at,lifecycle_version=lifecycle_version+1 WHERE id=target_id;
      INSERT INTO pandora_memory_native.memory_patches(id,user_id,namespace,memory_item_id,patch_type,reason,before_snapshot,after_snapshot,metadata,created_at)
        SELECT gen_random_uuid(),binding.memory_user_id,namespace::pandora_memory_native.pandora_namespace,target_id,'supersede',reason,to_jsonb(old_item),to_jsonb(m),jsonb_build_object('ownerReviewReceiptId',receipt_id,'replacementId',item_id),now_at
        FROM pandora_memory_native.memory_items m WHERE m.id=target_id;
      INSERT INTO pandora_memory_native.pandora_approval_audits(id,memory_item_id,project_id,action,actor_identity,actor_kind,from_state,to_state,reason,correlation_id,created_at)
        VALUES(gen_random_uuid(),target_id,project_id,'supersede',actor,'authenticated_owner','current','superseded',reason,correlation,now_at);
    END IF;
  END IF;

  INSERT INTO pandora_memory_native.memory_review_queue_decisions(id,review_item_id,user_id,namespace,action,from_status,to_status,reviewer_context,decision_metadata,created_at)
    VALUES(decision_id,r.id,binding.memory_user_id,namespace,action,r.status,next_status,
      jsonb_build_object('actor',actor,'bindingId',binding.id,'verifiedAt',p_verified_at,'authorityRef',binding.authority_ref),
      jsonb_build_object('ownerReviewReceiptId',receipt_id,'candidateId',c.id,'projectId',project_id,'expectedFingerprint',r.fingerprint,'snapshotSha256',snapshot->>'snapshot_sha256','fromVersion',r.lifecycle_version,'reason',reason),now_at);
  UPDATE pandora_memory_native.memory_review_queue_items SET status=next_status,
    updated_at=now_at,lifecycle_version=lifecycle_version+1,
    persisted_at=CASE WHEN action='approve' THEN now_at ELSE NULL END,
    persistence_status=CASE WHEN action='approve' THEN 'persisted' ELSE NULL END,
    persistence_execution_metadata=CASE WHEN action='approve' THEN jsonb_build_object('memoryItemId',item_id,'projectId',project_id,'ownerReviewReceiptId',receipt_id,'idempotencyKey',correlation) ELSE persistence_execution_metadata END
    WHERE id=r.id;
  UPDATE pandora_memory_native.memory_capture_candidates SET
    status=CASE action WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected' ELSE 'pending' END,
    reviewed_at=now_at WHERE id=c.id;
  INSERT INTO pandora_memory_native.pandora_approval_audits(id,memory_item_id,project_id,action,actor_identity,actor_kind,from_state,to_state,reason,correlation_id,created_at)
    VALUES(gen_random_uuid(),item_id,project_id,action,actor,'authenticated_owner',r.status,next_status,reason,correlation,now_at);
  result:=jsonb_build_object('ok',true,'receipt_id',receipt_id,'candidate_id',c.id,'review_item_id',r.id,
    'review_decision_id',decision_id,'project_id',project_id,'namespace',namespace,
    'status',CASE WHEN action='approve' THEN 'approved' ELSE next_status END,
    'memory_item_id',item_id,'content_hash',content_hash,'lifecycle_version',CASE WHEN item_id IS NOT NULL THEN 1 END,
    'review_version',r.lifecycle_version+1,'correction_of',target_id,'canonical_memory_written',action='approve',
    'idempotency_key',key,'idempotent_replay',false,'committed_at',now_at);
  INSERT INTO pandora_memory_native.memory_owner_review_receipts_v1(id,binding_id,project_id,namespace,memory_user_id,idempotency_key,request_sha256,snapshot_sha256,candidate_id,review_item_id,review_from_version,review_decision_id,memory_item_id,action,result,created_at)
    VALUES(receipt_id,binding.id,project_id,namespace,binding.memory_user_id,key,request_hash,snapshot->>'snapshot_sha256',c.id,r.id,r.lifecycle_version,decision_id,item_id,action,result,now_at);
  RETURN result;
END $$;

CREATE FUNCTION pandora_memory_native.memory_owner_receipt_v1(
  p_auth_issuer text,p_auth_subject uuid,p_verified_at timestamptz,
  p_project_id uuid,p_namespace text,p_idempotency_key text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE binding pandora_memory_native.memory_owner_review_bindings_v1%rowtype; result jsonb;
BEGIN
  binding:=pandora_memory_native.memory_owner_binding_v1(p_auth_issuer,p_auth_subject,p_verified_at,p_project_id,p_namespace);
  SELECT r.result INTO result FROM pandora_memory_native.memory_owner_review_receipts_v1 r
    WHERE r.binding_id=binding.id AND r.project_id=p_project_id AND r.namespace=p_namespace AND r.idempotency_key=p_idempotency_key;
  RETURN jsonb_build_object('found',result IS NOT NULL,'receipt',result);
END $$;

REVOKE ALL ON FUNCTION
  pandora_memory_native.memory_owner_binding_v1(text,uuid,timestamptz,uuid,text),
  pandora_memory_native.memory_owner_snapshot_v1(uuid,uuid,text,uuid,uuid),
  pandora_memory_native.memory_owner_candidate_v1(text,uuid,timestamptz,uuid,text,uuid,uuid),
  pandora_memory_native.memory_owner_review_v1(text,uuid,timestamptz,jsonb),
  pandora_memory_native.memory_owner_receipt_v1(text,uuid,timestamptz,uuid,text,text)
FROM PUBLIC,anon,authenticated,service_role,pandora_memory_runtime,pandora_memory_owner_executor;
GRANT EXECUTE ON FUNCTION
  pandora_memory_native.memory_owner_candidate_v1(text,uuid,timestamptz,uuid,text,uuid,uuid),
  pandora_memory_native.memory_owner_review_v1(text,uuid,timestamptz,jsonb),
  pandora_memory_native.memory_owner_receipt_v1(text,uuid,timestamptz,uuid,text,text)
TO pandora_memory_owner_executor;

COMMENT ON FUNCTION pandora_memory_native.memory_owner_review_v1(text,uuid,timestamptz,jsonb) IS
  'Owner-transport-only, active exact human binding required. Workload proposal/plan approval is insufficient. Immutable snapshot CAS, atomic reviewed append/correction, audit/history and idempotent reconciliation. No owner is activated by this migration.';
COMMIT;
