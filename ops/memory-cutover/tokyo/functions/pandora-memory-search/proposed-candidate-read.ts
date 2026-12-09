// Pending evidence is a separate, opt-in read surface. It never enters canon.
export type ProposedReadInput = {
  principal: {
    memory_user_id: string;
    environment: string;
    issuer: string;
    audience: string;
    subject: string;
    owner_id: string;
    project_id: string;
    project_name: string;
    is_active: boolean;
    allowed_namespaces: string[];
    scopes: string[];
  };
  namespace: string;
  projectId: string;
  projectKey: string;
  terms: string[];
  maxItems: number;
};

const PRINCIPAL_KEY = "pandora-mcpmaster-production";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROJECT_KEY = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const KINDS = new Set(["owner_instruction", "verified_build", "verified_preview", "verified_publish", "verified_repair", "repeated_failure"]);
const STAGES = new Set(["documented", "implemented", "tested", "deployed", "production_verified"]);
const SOURCES: Record<string, { review: string; intake: string; prefix: string }> = {
  "pandora-post-task": { review: "pandora_outcome", intake: "pandora_evidence_candidate_v1", prefix: "pandora-evidence" },
  "projectos-post-task": { review: "projectos_outcome", intake: "projectos_evidence_candidate_v1", prefix: "projectos-evidence" },
};

export type CandidateReadScope = Omit<ProposedReadInput, "terms" | "maxItems">;

export function validCandidateReadScope(input: CandidateReadScope): boolean {
  const p = input?.principal;
  return !!p && p.is_active === true && UUID.test(p.memory_user_id) &&
    [p.environment, p.issuer, p.audience, p.subject, p.owner_id, p.project_id, p.project_name]
      .every(value => typeof value === "string" && value.length > 0 && value.length <= 1000) &&
    Array.isArray(p.scopes) && p.scopes.includes("memory:read") &&
    ["real_life", "au"].includes(input.namespace) &&
    Array.isArray(p.allowed_namespaces) && p.allowed_namespaces.includes(input.namespace) &&
    UUID.test(input.projectId) && PROJECT_KEY.test(input.projectKey);
}

export function validProposedReadInput(input: ProposedReadInput): boolean {
  return validCandidateReadScope(input) &&
    Number.isInteger(input.maxItems) && input.maxItems >= 1 && input.maxItems <= 50 &&
    Array.isArray(input.terms) && input.terms.length <= 12 &&
    input.terms.every(term => typeof term === "string" && term.length >= 3 && term.length <= 64);
}

// Defense in depth: a malformed/out-of-scope adapter row is never surfaced.
export function sanitizeProposedRows(rows: unknown, input: ProposedReadInput) {
  if (!validProposedReadInput(input) || !Array.isArray(rows) || rows.length > 50) {
    throw new Error("PROPOSED_READ_INVALID");
  }
  const seen = new Set<string>();
  return rows.filter((row: any) => {
    const source = row && SOURCES[row.source];
    return source && UUID.test(row.id) && UUID.test(row.review_item_id) &&
      row.user_id === input.principal.memory_user_id && row.review_user_id === row.user_id &&
      row.namespace === input.namespace && row.review_namespace === row.namespace &&
      row.project_id === input.projectId && row.project_key === input.projectKey &&
      row.review_project_id === input.projectId && row.review_project_key === input.projectKey &&
      row.status === "pending" && row.requires_review === true && row.raw_excerpt === null &&
      row.should_capture === true && row.stale_status === "active" && row.sensitivity === "low" &&
      row.review_status === "pending_review" && row.review_requires_review === true &&
      row.review_candidate_type === source.review && row.intake_kind === source.intake &&
      row.review_candidate_id === row.id && row.review_source_ref === row.source_ref &&
      row.privacy_scan_passed === true && typeof row.fingerprint === "string" &&
      /^[a-f0-9]{64}$/.test(row.fingerprint) && row.review_fingerprint === row.fingerprint &&
      typeof row.idempotency_key === "string" && /^[A-Za-z0-9._:-]{16,160}$/.test(row.idempotency_key) &&
      row.source_ref === `${source.prefix}:${input.projectId}:${row.idempotency_key}` &&
      typeof row.title === "string" && row.title.length > 0 && row.title.length <= 200 &&
      typeof row.summary === "string" && row.summary.length > 0 && row.summary.length <= 1800 &&
      KINDS.has(row.evidence_kind) && STAGES.has(row.proof_stage) &&
      (row.evidence_kind !== "owner_instruction" || row.proof_stage === "documented") &&
      typeof row.created_at === "string" && Number.isFinite(Date.parse(row.created_at)) &&
      input.terms.some(term => `${row.title} ${row.summary}`.toLowerCase().includes(term.toLowerCase())) &&
      !seen.has(row.id) && !!seen.add(row.id);
  }).slice(0, input.maxItems).map((row: any) => ({
    id: row.id,
    review_item_id: row.review_item_id,
    namespace: input.namespace,
    project_id: input.projectId,
    project_key: input.projectKey,
    title: row.title,
    summary: row.summary,
    proof_stage: row.proof_stage,
    evidence_kind: row.evidence_kind,
    status: "pending_review" as const,
    approved: false as const,
    canonical: false as const,
    created_at: row.created_at,
    source_ref: row.source_ref,
  }));
}

// The only new native SQL surface is this fixed, parameter-bound SELECT.
// Identity and grants are revalidated in the same statement as the row read.
export async function readProposedCandidatesWith(tx: any, input: ProposedReadInput) {
  if (!validProposedReadInput(input)) throw new Error("PROPOSED_READ_DENIED");
  const p = input.principal;
  if (input.terms.length === 0) return [];
  const rows = await tx`
    select c.id::text, c.user_id::text, c.namespace, c.title, c.summary,
      c.status, c.requires_review, c.raw_excerpt, c.source, c.source_ref,
      c.should_capture, c.stale_status, c.sensitivity,
      to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
      c.metadata->>'project_id' as project_id, c.metadata->>'project_key' as project_key,
      c.metadata->>'proof_stage' as proof_stage, c.metadata->>'evidence_kind' as evidence_kind,
      c.metadata->>'intake_kind' as intake_kind, c.metadata->>'idempotency_key' as idempotency_key,
      c.metadata->>'fingerprint' as fingerprint,
      (c.metadata->'privacy_scan_passed' = 'true'::jsonb) as privacy_scan_passed,
      r.id::text as review_item_id, r.user_id::text as review_user_id,
      r.namespace as review_namespace, r.status as review_status,
      r.requires_review as review_requires_review, r.candidate_type as review_candidate_type,
      r.source_ref as review_source_ref, r.fingerprint as review_fingerprint,
      r.audit_metadata->>'candidateId' as review_candidate_id,
      r.source_metadata->>'projectId' as review_project_id,
      r.source_metadata->>'projectKey' as review_project_key
    from pandora_memory_native.memory_capture_candidates c
    join pandora_memory_native.memory_review_queue_items r
      on r.user_id = c.user_id and r.namespace = c.namespace and r.source_ref = c.source_ref
      and r.audit_metadata->>'candidateId' = c.id::text
      and r.fingerprint = c.metadata->>'fingerprint'
    join pandora_memory_native.pandora_projects project
      on project.id = ${input.projectId}::uuid and project.project_key = ${input.projectKey}
      and project.memory_namespace = ${input.namespace} and project.lifecycle_status = 'active'
    join pandora_memory_native.pandora_project_grants grant_row
      on grant_row.project_id = project.id and grant_row.principal_key = ${PRINCIPAL_KEY}
      and grant_row.environment = ${p.environment} and grant_row.is_active
      and grant_row.can_read and grant_row.can_propose and grant_row.revoked_at is null
    join pandora_memory_native.pandora_service_principals principal
      on principal.principal_key = ${PRINCIPAL_KEY} and principal.is_active
      and principal.memory_user_id = ${p.memory_user_id}::uuid and principal.environment = ${p.environment}
      and principal.issuer = ${p.issuer} and principal.audience = ${p.audience}
      and principal.subject = ${p.subject} and principal.owner_id = ${p.owner_id}
      and principal.project_id = ${p.project_id} and principal.project_name = ${p.project_name}
      and 'memory:read' = any(principal.scopes) and ${input.namespace} = any(principal.allowed_namespaces)
    where c.user_id = principal.memory_user_id and c.namespace = ${input.namespace}
      and c.metadata->>'project_id' = project.id::text and c.metadata->>'project_key' = project.project_key
      and r.source_metadata->>'projectId' = project.id::text and r.source_metadata->>'projectKey' = project.project_key
      and c.status = 'pending' and c.requires_review and c.raw_excerpt is null
      and c.should_capture and c.stale_status = 'active' and c.sensitivity = 'low'
      and c.metadata->'privacy_scan_passed' = 'true'::jsonb
      and r.status = 'pending_review' and r.requires_review
      and ((c.source = 'pandora-post-task' and r.candidate_type = 'pandora_outcome'
            and c.metadata->>'intake_kind' = 'pandora_evidence_candidate_v1'
            and c.source_ref = 'pandora-evidence:' || project.id::text || ':' || (c.metadata->>'idempotency_key'))
        or (c.source = 'projectos-post-task' and r.candidate_type = 'projectos_outcome'
            and c.metadata->>'intake_kind' = 'projectos_evidence_candidate_v1'
            and c.source_ref = 'projectos-evidence:' || project.id::text || ':' || (c.metadata->>'idempotency_key')))
      and exists (select 1 from unnest(${tx.array(input.terms)}::text[]) as search_terms(value)
        where strpos(lower(c.title || ' ' || c.summary), lower(search_terms.value)) > 0)
    order by c.created_at desc, c.id asc
    limit ${input.maxItems}::int`;
  return sanitizeProposedRows(rows, input);
}
