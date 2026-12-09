-- Synthetic disposable PostgreSQL fixture, shaped from the read-only Tokyo
-- column/enum catalog observed 2026-12-09. Contains no production row contents.
DO $$ BEGIN
 IF current_database()<>'plugin_owner_lifecycle_test'
    OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('public','pandora_memory_native') AND c.relkind IN ('r','p','v','m')) THEN
   RAISE EXCEPTION 'OWNER_LIFECYCLE_TEST_REQUIRES_EMPTY_DISPOSABLE_DATABASE';
 END IF;
END $$;
CREATE SCHEMA pandora_memory_native;
CREATE SCHEMA extensions;
-- Real PostgreSQL SHA-256; extension-independent fixture shim.
CREATE FUNCTION extensions.digest(bytea,text) RETURNS bytea LANGUAGE sql IMMUTABLE AS
 'SELECT CASE WHEN $2=''sha256'' THEN pg_catalog.sha256($1) ELSE NULL END';
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE pandora_memory_runtime NOLOGIN NOINHERIT NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT pandora_memory_runtime TO postgres;
GRANT USAGE ON SCHEMA pandora_memory_native TO pandora_memory_runtime;

CREATE TYPE pandora_memory_native.memory_type AS ENUM ('observation','user_preference','soft_canon','hard_canon','contradiction','retcon_candidate','real_life_fact','business_fact','relationship_signal','risk_signal');

CREATE TYPE pandora_memory_native.canon_status AS ENUM ('draft','soft_canon','hard_canon','retconned','disputed');

CREATE TYPE pandora_memory_native.memory_strength AS ENUM ('low','medium','high','locked');

CREATE TYPE pandora_memory_native.pandora_namespace AS ENUM ('real_life','au');

CREATE TYPE pandora_memory_native.evidence_source_type AS ENUM ('screenshot','email','document','user_statement','conversation_turn','url','uploaded_file','manual_admin_entry','other');

CREATE TABLE pandora_memory_native.memory_items (
  id uuid NOT NULL PRIMARY KEY,
  user_id uuid NOT NULL,
  namespace pandora_memory_native.pandora_namespace NOT NULL,
  memory_type pandora_memory_native.memory_type NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  strength pandora_memory_native.memory_strength NOT NULL,
  confidence numeric NOT NULL,
  canon_status pandora_memory_native.canon_status NOT NULL,
  source_summary text,
  metadata jsonb NOT NULL,
  is_active boolean NOT NULL,
  created_at timestamp with time zone NOT NULL,
  updated_at timestamp with time zone NOT NULL,
  project_id uuid,
  record_type text,
  content_hash text,
  idempotency_key text,
  ingestion_version integer NOT NULL,
  source_type text,
  source_url text,
  source_repository text,
  source_branch text,
  source_commit_sha text,
  source_path text,
  source_issue_number integer,
  effective_at timestamp with time zone,
  review_due_at timestamp with time zone,
  superseded_by uuid,
  superseded_at timestamp with time zone,
  revoked_at timestamp with time zone,
  revocation_reason text,
  created_by text,
  approved_by text,
  approved_at timestamp with time zone,
  correlation_id text,
  knowledge_schema_version text,
  authority_kind text,
  authority_ref text,
  provenance jsonb,
  evidence_refs jsonb,
  observed_at timestamp with time zone,
  promotion_basis text,
  correction_of uuid,
  confidence_basis text,
  supersession_reason text
);

CREATE TABLE pandora_memory_native.memory_sources (
  id uuid NOT NULL PRIMARY KEY,
  user_id uuid NOT NULL,
  namespace pandora_memory_native.pandora_namespace NOT NULL,
  memory_item_id uuid,
  source_type pandora_memory_native.evidence_source_type NOT NULL,
  source_ref text,
  excerpt text,
  confidence numeric NOT NULL,
  metadata jsonb NOT NULL,
  created_at timestamp with time zone NOT NULL
);

CREATE TABLE pandora_memory_native.memory_capture_candidates (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  user_id uuid NOT NULL,
  namespace text NOT NULL,
  source text NOT NULL,
  source_ref text,
  raw_excerpt text,
  redacted_excerpt text,
  memory_type text,
  title text,
  summary text,
  importance integer,
  sensitivity text,
  confidence numeric,
  should_capture boolean,
  requires_review boolean,
  status text DEFAULT 'pending'::text,
  reason text,
  people jsonb DEFAULT '[]'::jsonb,
  projects jsonb DEFAULT '[]'::jsonb,
  risks jsonb DEFAULT '[]'::jsonb,
  tags jsonb DEFAULT '[]'::jsonb,
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamp with time zone DEFAULT now(),
  reviewed_at timestamp with time zone,
  captured_event_id uuid,
  usefulness_score numeric,
  confidence_score numeric,
  freshness_score numeric,
  retrieval_weight numeric,
  stale_status text,
  scoring_version text,
  scored_at timestamp with time zone,
  project_id uuid,
  record_type text DEFAULT 'memory_candidate'::text NOT NULL,
  provider text,
  model text,
  model_revision text,
  task_class text,
  routing_policy_version text,
  source_run_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  evidence_refs text[] DEFAULT '{}'::text[] NOT NULL,
  evidence_window_start timestamp with time zone,
  evidence_window_end timestamp with time zone,
  sample_count bigint,
  verification_pass_count bigint DEFAULT 0 NOT NULL,
  negative_outcome_count bigint DEFAULT 0 NOT NULL,
  execution_status text,
  verification_status text,
  downstream_outcome_status text,
  quality_signal numeric,
  latency_ms bigint,
  estimated_cost_micros bigint,
  billed_cost_micros bigint,
  source_system text,
  source_commit text,
  source_deployment_ref text,
  review_due_at timestamp with time zone
);

CREATE TABLE pandora_memory_native.memory_review_queue_items (
  id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
  user_id uuid NOT NULL,
  namespace text NOT NULL,
  status text NOT NULL,
  candidate_type text NOT NULL,
  normalized_text text NOT NULL,
  evidence_snapshot jsonb NOT NULL,
  sensitivity_snapshot jsonb NOT NULL,
  namespace_snapshot jsonb NOT NULL,
  source_metadata jsonb NOT NULL,
  audit_metadata jsonb NOT NULL,
  append_only boolean DEFAULT true NOT NULL,
  proposed_operation text DEFAULT 'append'::text NOT NULL,
  requires_review boolean DEFAULT true NOT NULL,
  source_ref text,
  request_hash text,
  fingerprint text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  archived_at timestamp with time zone,
  persisted_at timestamp with time zone,
  persistence_status text,
  persistence_execution_metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
  proposed_record_type text,
  proposed_authority_kind text,
  proposed_authority_ref text,
  proposed_confidence numeric,
  proposed_observed_at timestamp with time zone,
  proposed_effective_at timestamp with time zone,
  proposed_provenance jsonb,
  proposed_evidence_refs jsonb,
  proposed_promotion_basis text,
  proposed_correction_of uuid,
  explicit_policy_authorization boolean DEFAULT false NOT NULL
);

CREATE TABLE pandora_memory_native.memory_review_queue_decisions (
  id uuid NOT NULL PRIMARY KEY,
  review_item_id uuid NOT NULL,
  user_id uuid NOT NULL,
  namespace text NOT NULL,
  action text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  reviewer_context jsonb NOT NULL,
  decision_metadata jsonb NOT NULL,
  created_at timestamp with time zone NOT NULL
);

CREATE TABLE pandora_memory_native.memory_patches (
  id uuid NOT NULL PRIMARY KEY,
  user_id uuid NOT NULL,
  namespace pandora_memory_native.pandora_namespace NOT NULL,
  memory_item_id uuid NOT NULL,
  patch_type text NOT NULL,
  reason text,
  before_snapshot jsonb,
  after_snapshot jsonb NOT NULL,
  metadata jsonb NOT NULL,
  created_at timestamp with time zone NOT NULL
);

CREATE TABLE pandora_memory_native.pandora_memory_record_versions (
  id uuid NOT NULL PRIMARY KEY,
  memory_item_id uuid NOT NULL,
  version integer NOT NULL,
  title text,
  body text,
  canon_status text NOT NULL,
  content_hash text,
  changed_by text,
  change_reason text,
  correlation_id text,
  created_at timestamp with time zone NOT NULL
);

CREATE TABLE pandora_memory_native.pandora_approval_audits (
  id uuid NOT NULL PRIMARY KEY,
  memory_item_id uuid,
  project_id uuid,
  action text NOT NULL,
  actor_identity text NOT NULL,
  actor_kind text NOT NULL,
  from_state text,
  to_state text,
  reason text,
  correlation_id text,
  created_at timestamp with time zone NOT NULL
);

CREATE TABLE pandora_memory_native.pandora_projects(
 id uuid PRIMARY KEY,project_key text NOT NULL,canonical_name text NOT NULL,
 memory_namespace text NOT NULL,lifecycle_status text NOT NULL,
 github_owner text,github_repository text,supabase_project_ref text,
 vercel_project_id text,production_url text,confidentiality text,
 created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now()
);
CREATE TABLE pandora_memory_native.pandora_service_principals(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),principal_key text NOT NULL UNIQUE,
 memory_user_id uuid NOT NULL,environment text NOT NULL,allowed_namespaces text[] NOT NULL,
 scopes text[] NOT NULL,is_active boolean NOT NULL
);
CREATE TABLE pandora_memory_native.pandora_project_grants(
 id uuid PRIMARY KEY,principal_key text NOT NULL REFERENCES pandora_memory_native.pandora_service_principals(principal_key),
 project_id uuid NOT NULL REFERENCES pandora_memory_native.pandora_projects(id),
 environment text NOT NULL,allowed_record_types text[] NOT NULL,can_read boolean NOT NULL,
 can_propose boolean NOT NULL,can_approve boolean NOT NULL,is_active boolean NOT NULL,
 revoked_at timestamptz,revocation_reason text,created_at timestamptz NOT NULL,
 updated_at timestamptz NOT NULL,UNIQUE(principal_key,project_id,environment)
);
DO $$ DECLARE t record; BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='pandora_memory_native' LOOP
   EXECUTE format('ALTER TABLE pandora_memory_native.%I ENABLE ROW LEVEL SECURITY',t.tablename);
   EXECUTE format('ALTER TABLE pandora_memory_native.%I FORCE ROW LEVEL SECURITY',t.tablename);
 END LOOP;
END $$;
GRANT SELECT ON pandora_memory_native.memory_items,pandora_memory_native.pandora_project_grants,
 pandora_memory_native.pandora_service_principals,pandora_memory_native.pandora_projects TO pandora_memory_runtime;
GRANT SELECT,INSERT ON pandora_memory_native.memory_capture_candidates,
 pandora_memory_native.memory_review_queue_items TO pandora_memory_runtime;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['memory_items','pandora_project_grants','pandora_service_principals','pandora_projects','memory_capture_candidates','memory_review_queue_items'] LOOP
   EXECUTE format('CREATE POLICY runtime_select ON pandora_memory_native.%I FOR SELECT TO pandora_memory_runtime USING(true)',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['memory_capture_candidates','memory_review_queue_items'] LOOP
   EXECUTE format('CREATE POLICY runtime_insert ON pandora_memory_native.%I FOR INSERT TO pandora_memory_runtime WITH CHECK(true)',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['memory_items','pandora_project_grants','pandora_service_principals','pandora_projects'] LOOP
   EXECUTE format('CREATE POLICY runtime_lock ON pandora_memory_native.%I FOR UPDATE TO pandora_memory_runtime USING(true) WITH CHECK(false)',t);
   EXECUTE format('GRANT UPDATE(id) ON pandora_memory_native.%I TO pandora_memory_runtime',t);
 END LOOP;
END $$;
INSERT INTO pandora_memory_native.pandora_projects(id,project_key,canonical_name,memory_namespace,lifecycle_status)
 VALUES('43f619bb-ecc2-4a9a-bd56-424325eb81ac','memory','Synthetic Memory fixture','real_life','active'),
       ('33333333-3333-4333-8333-333333333333','other-project','Synthetic other scope','real_life','active');
INSERT INTO pandora_memory_native.pandora_service_principals(principal_key,memory_user_id,environment,allowed_namespaces,scopes,is_active)
 VALUES('pandora-mcpmaster-production','0a436417-517f-461f-819f-08f66899cdda','production',ARRAY['real_life'],ARRAY['memory:health','memory:read','memory:write'],true);
INSERT INTO pandora_memory_native.pandora_project_grants(id,principal_key,project_id,environment,allowed_record_types,can_read,can_propose,can_approve,is_active,created_at,updated_at)
 VALUES('13cc5399-0067-4128-ae4e-ca57bbc7e95f','pandora-mcpmaster-production','43f619bb-ecc2-4a9a-bd56-424325eb81ac','production',
 ARRAY['project_identity','repository','architecture','decision','roadmap','governance_rule','authentication_model','integration_state','deployment_rule','branding_requirement','source_of_truth','task','risk','artifact'],
 true,false,false,true,'2026-09-19T15:18:11.820691Z','2026-10-01T07:09:21.89105Z');
