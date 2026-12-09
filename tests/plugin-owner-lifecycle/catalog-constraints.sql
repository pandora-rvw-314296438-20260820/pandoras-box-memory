-- Actual Tokyo native review CHECK constraints observed read-only 2026-12-09.
-- These are included in the disposable fixture; they are not provider migrations.
ALTER TABLE pandora_memory_native.memory_review_queue_items ADD CONSTRAINT memory_review_queue_items_append_only_check CHECK ((append_only IS TRUE));

ALTER TABLE pandora_memory_native.memory_review_queue_items ADD CONSTRAINT memory_review_queue_items_m5_authority_check CHECK (((proposed_record_type IS NULL) OR
CASE proposed_record_type
    WHEN 'fact'::text THEN ((proposed_authority_kind = ANY (ARRAY['verified_evidence'::text, 'provider_truth'::text, 'runtime_truth'::text, 'owner_statement'::text])) AND ((proposed_provenance ->> 'semanticSource'::text) = ANY (ARRAY['observation'::text, 'owner_decision'::text])) AND (explicit_policy_authorization IS FALSE))
    WHEN 'pattern'::text THEN ((proposed_authority_kind = 'inference'::text) AND ((proposed_provenance ->> 'semanticSource'::text) = 'inference'::text) AND (explicit_policy_authorization IS FALSE))
    WHEN 'policy'::text THEN ((((proposed_authority_kind = 'explicit_current_user_instruction'::text) AND ((proposed_provenance ->> 'semanticSource'::text) = 'owner_decision'::text)) OR ((proposed_authority_kind = 'active_explicit_standing_policy'::text) AND ((proposed_provenance ->> 'semanticSource'::text) = 'authoritative_policy'::text))) AND (explicit_policy_authorization IS TRUE))
    WHEN 'procedure'::text THEN ((proposed_authority_kind = 'verified_outcome'::text) AND ((proposed_provenance ->> 'semanticSource'::text) = 'observation'::text) AND (explicit_policy_authorization IS FALSE))
    WHEN 'failure_lesson'::text THEN ((proposed_authority_kind = ANY (ARRAY['verified_incident'::text, 'verified_outcome'::text])) AND ((proposed_provenance ->> 'semanticSource'::text) = 'observation'::text) AND (explicit_policy_authorization IS FALSE))
    WHEN 'outcome'::text THEN ((proposed_authority_kind = ANY (ARRAY['runtime_truth'::text, 'provider_truth'::text, 'verified_evidence'::text])) AND ((proposed_provenance ->> 'semanticSource'::text) = 'observation'::text) AND (explicit_policy_authorization IS FALSE))
    WHEN 'provider_performance'::text THEN ((proposed_authority_kind = 'measured_evidence'::text) AND ((proposed_provenance ->> 'semanticSource'::text) = 'observation'::text) AND (explicit_policy_authorization IS FALSE))
    ELSE false
END));

ALTER TABLE pandora_memory_native.memory_review_queue_items ADD CONSTRAINT memory_review_queue_items_m5_record_type_check CHECK (((proposed_record_type IS NULL) OR (proposed_record_type = ANY (ARRAY['fact'::text, 'pattern'::text, 'policy'::text, 'procedure'::text, 'failure_lesson'::text, 'outcome'::text, 'provider_performance'::text]))));

ALTER TABLE pandora_memory_native.memory_review_queue_items ADD CONSTRAINT memory_review_queue_items_m5_shape_check CHECK (((proposed_record_type IS NULL) OR ((proposed_authority_kind IS NOT NULL) AND (NULLIF(TRIM(BOTH FROM proposed_authority_ref), ''::text) IS NOT NULL) AND (proposed_confidence IS NOT NULL) AND (proposed_confidence >= (0)::numeric) AND (proposed_confidence <= (1)::numeric) AND (proposed_observed_at IS NOT NULL) AND (proposed_effective_at IS NOT NULL) AND (proposed_provenance IS NOT NULL) AND (jsonb_typeof(proposed_provenance) = 'object'::text) AND (proposed_provenance ? 'sourceType'::text) AND (proposed_provenance ? 'sourceLocator'::text) AND (proposed_provenance ? 'observedAt'::text) AND (proposed_provenance ? 'semanticSource'::text) AND (NULLIF(TRIM(BOTH FROM (proposed_provenance ->> 'sourceType'::text)), ''::text) IS NOT NULL) AND (NULLIF(TRIM(BOTH FROM (proposed_provenance ->> 'sourceLocator'::text)), ''::text) IS NOT NULL) AND (NULLIF(TRIM(BOTH FROM (proposed_provenance ->> 'observedAt'::text)), ''::text) IS NOT NULL) AND (NULLIF(TRIM(BOTH FROM (proposed_provenance ->> 'semanticSource'::text)), ''::text) IS NOT NULL) AND (octet_length((proposed_provenance)::text) <= 16384) AND (proposed_evidence_refs IS NOT NULL) AND (jsonb_typeof(proposed_evidence_refs) = 'array'::text) AND (jsonb_array_length(proposed_evidence_refs) > 0) AND (octet_length((proposed_evidence_refs)::text) <= 32768) AND (NULLIF(TRIM(BOTH FROM proposed_promotion_basis), ''::text) IS NOT NULL) AND (octet_length(proposed_promotion_basis) <= 4096))));

ALTER TABLE pandora_memory_native.memory_review_queue_items ADD CONSTRAINT memory_review_queue_items_namespace_check CHECK ((namespace = ANY (ARRAY['real_life'::text, 'au'::text])));

ALTER TABLE pandora_memory_native.memory_review_queue_items ADD CONSTRAINT memory_review_queue_items_operation_check CHECK ((proposed_operation = 'append'::text));

ALTER TABLE pandora_memory_native.memory_review_queue_items ADD CONSTRAINT memory_review_queue_items_status_check CHECK ((status = ANY (ARRAY['pending_review'::text, 'needs_clarification'::text, 'blocked_namespace_mismatch'::text, 'blocked_sensitive'::text, 'blocked_policy'::text, 'approved_for_append'::text, 'rejected'::text, 'archived'::text])));

