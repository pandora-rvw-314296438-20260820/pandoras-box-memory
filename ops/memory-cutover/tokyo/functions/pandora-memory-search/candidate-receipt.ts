import {
  type CandidateReadScope,
  validCandidateReadScope,
} from "./proposed-candidate-read.ts";

type JsonRecord = Record<string, unknown>;
export type CandidateReceiptInput = CandidateReadScope & {
  candidateId: string;
};
const PRINCIPAL_KEY = "pandora-mcpmaster-production";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_LIFECYCLE_VERSION = 2147483647;
const PROJECT_KEY = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const REVIEW_STATUSES = new Set([
  "pending_review",
  "needs_clarification",
  "blocked_namespace_mismatch",
  "blocked_sensitive",
  "blocked_policy",
  "approved_for_append",
  "rejected",
  "archived",
]);
const KINDS = new Set([
  "owner_instruction",
  "verified_build",
  "verified_preview",
  "verified_publish",
  "verified_repair",
  "repeated_failure",
]);
const STAGES = new Set([
  "documented",
  "implemented",
  "tested",
  "deployed",
  "production_verified",
]);
const SOURCES: Record<
  string,
  { review: string; intake: string; prefix: string }
> = {
  "pandora-post-task": {
    review: "pandora_outcome",
    intake: "pandora_evidence_candidate_v1",
    prefix: "pandora-evidence",
  },
  "projectos-post-task": {
    review: "projectos_outcome",
    intake: "projectos_evidence_candidate_v1",
    prefix: "projectos-evidence",
  },
};
const record = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const timestamp = (value: unknown): value is string =>
  text(value, 64) && Number.isFinite(Date.parse(value));
const requireThat = (condition: unknown) => {
  if (!condition) throw new Error("CANDIDATE_READ_INVALID");
};

export function validCandidateReceiptInput(
  input: CandidateReceiptInput,
): boolean {
  return validCandidateReadScope(input) && UUID.test(input.candidateId);
}

/**
 * Receipt inspection is separate from search. It follows the persisted review
 * status, including rejection/archive, and never treats a proposal as canon.
 * It verifies the recorded candidate/review fingerprint; it does not recompute
 * the historical JSON fingerprint from reordered JSONB.
 */
export function sanitizeCandidateReceiptRows(
  rows: unknown,
  input: CandidateReceiptInput,
) {
  requireThat(
    validCandidateReceiptInput(input) && Array.isArray(rows) &&
      rows.length <= 1,
  );
  const row = (rows as JsonRecord[])[0];
  if (!row) return null;
  requireThat(record(row));
  const source = typeof row.source === "string"
    ? SOURCES[row.source]
    : undefined;
  requireThat(
    source &&
      row.id === input.candidateId &&
      row.user_id === input.principal.memory_user_id &&
      row.namespace === input.namespace && row.project_id === input.projectId &&
      row.project_key === input.projectKey &&
      row.review_user_id === row.user_id &&
      row.review_namespace === row.namespace &&
      row.review_project_id === input.projectId &&
      row.review_project_key === input.projectKey &&
      text(row.review_item_id, 36) && UUID.test(row.review_item_id) &&
      row.review_candidate_id === row.id &&
      row.review_source_ref === row.source_ref &&
      row.review_candidate_type === source.review &&
      row.intake_kind === source.intake &&
      row.requires_review === true && row.review_requires_review === true &&
      row.review_append_only === true &&
      row.review_proposed_operation === "append" &&
      text(row.fingerprint, 64) && SHA256.test(row.fingerprint) &&
      row.review_fingerprint === row.fingerprint &&
      row.review_request_hash === row.fingerprint &&
      text(row.idempotency_key, 160) &&
      /^[A-Za-z0-9._:-]{16,160}$/.test(row.idempotency_key) &&
      row.source_ref ===
        `${source.prefix}:${input.projectId}:${row.idempotency_key}` &&
      text(row.title, 200) && text(row.summary, 1800) &&
      row.review_normalized_text === row.summary &&
      typeof row.review_status === "string" &&
      REVIEW_STATUSES.has(row.review_status) &&
      typeof row.status === "string" && /^[a-z_]{1,48}$/.test(row.status) &&
      typeof row.evidence_kind === "string" && KINDS.has(row.evidence_kind) &&
      typeof row.proof_stage === "string" && STAGES.has(row.proof_stage) &&
      (row.evidence_kind !== "owner_instruction" ||
        row.proof_stage === "documented") &&
      timestamp(row.created_at) && timestamp(row.review_updated_at),
  );

  const correctionValues = [
    row.correction_of,
    row.correction_expected_content_hash,
    row.correction_expected_version,
    row.review_correction_of,
    row.review_correction_expected_content_hash,
    row.review_correction_expected_version,
  ];
  const hasCorrection = correctionValues.some((value) => value != null);
  let correction: JsonRecord = {};
  if (hasCorrection) {
    const versionText = String(row.correction_expected_version ?? "");
    requireThat(
      text(row.correction_of, 36) && UUID.test(row.correction_of) &&
        text(row.correction_expected_content_hash, 64) &&
        SHA256.test(row.correction_expected_content_hash) &&
        /^[1-9][0-9]{0,14}$/.test(versionText) &&
        Number.isSafeInteger(Number(versionText)) &&
        Number(versionText) <= MAX_LIFECYCLE_VERSION &&
        row.review_correction_of === row.correction_of &&
        row.review_correction_expected_content_hash ===
          row.correction_expected_content_hash &&
        String(row.review_correction_expected_version ?? "") === versionText,
    );
    correction = {
      correction_of: row.correction_of,
      correction_expected_content_hash: row.correction_expected_content_hash,
      correction_expected_version: Number(versionText),
    };
  }

  const hasPersistenceClaim = row.review_persistence_status === "persisted" ||
    row.review_persisted_at != null ||
    row.review_persisted_memory_item_id != null;
  let persistedMemoryItemId: string | null = null;
  let canonicalMemoryWritten = false;
  let canonicalEligible = false;
  let canonicalState = "not_persisted";
  if (hasPersistenceClaim) {
    requireThat(
      row.review_persistence_status === "persisted" &&
        timestamp(row.review_persisted_at) &&
        ["approved_for_append", "archived"].includes(
          String(row.review_status),
        ) &&
        text(row.review_persisted_memory_item_id, 36) &&
        UUID.test(row.review_persisted_memory_item_id) &&
        row.review_persistence_project_id === input.projectId &&
        row.linked_memory_item_id === row.review_persisted_memory_item_id &&
        row.linked_memory_user_id === input.principal.memory_user_id &&
        row.linked_memory_namespace === input.namespace &&
        row.linked_memory_project_id === input.projectId &&
        row.linked_memory_review_item_id === row.review_item_id &&
        row.linked_memory_candidate_id === input.candidateId &&
        row.linked_memory_source_ref === row.source_ref &&
        text(row.linked_memory_review_decision_id, 36) &&
        UUID.test(row.linked_memory_review_decision_id) &&
        typeof row.linked_memory_is_active === "boolean" &&
        text(row.linked_memory_canon_status, 64) &&
        (row.linked_memory_revoked_at == null ||
          timestamp(row.linked_memory_revoked_at)) &&
        (row.linked_memory_superseded_at == null ||
          timestamp(row.linked_memory_superseded_at)) &&
        (row.linked_memory_superseded_by == null ||
          (text(row.linked_memory_superseded_by, 36) &&
            UUID.test(row.linked_memory_superseded_by))),
    );
    persistedMemoryItemId = row.linked_memory_item_id as string;
    canonicalMemoryWritten = text(row.linked_memory_approved_by, 1000) &&
      timestamp(row.linked_memory_approved_at) &&
      ["hard_canon", "soft_canon", "retconned"].includes(
        String(row.linked_memory_canon_status),
      );
    const revoked = row.linked_memory_revoked_at != null;
    const superseded = row.linked_memory_superseded_at != null ||
      row.linked_memory_superseded_by != null;
    canonicalEligible = canonicalMemoryWritten && !revoked && !superseded &&
      row.linked_memory_is_active === true &&
      ["hard_canon", "soft_canon"].includes(
        String(row.linked_memory_canon_status),
      ) &&
      Array.isArray(row.allowed_record_types) &&
      row.allowed_record_types.includes(row.linked_memory_record_type);
    canonicalState = revoked
      ? "revoked"
      : superseded
      ? "superseded"
      : !canonicalMemoryWritten
      ? "unapproved"
      : canonicalEligible
      ? "current"
      : "not_retrievable";
  } else {
    requireThat(row.linked_memory_item_id == null);
  }

  const contentVisible = row.raw_excerpt === null &&
    row.sensitivity === "low" &&
    row.privacy_scan_passed === true &&
    !String(row.review_status).startsWith("blocked_");
  return {
    schema_version: "memory.candidate-receipt.v1",
    candidate_id: input.candidateId,
    review_item_id: row.review_item_id as string,
    namespace: input.namespace,
    project_id: input.projectId,
    project_key: input.projectKey,
    fingerprint: row.fingerprint as string,
    fingerprint_basis: "persisted_candidate_and_review",
    ...correction,
    status: row.review_status as string,
    candidate_status: row.status as string,
    proof_stage: row.proof_stage as string,
    evidence_kind: row.evidence_kind as string,
    created_at: row.created_at as string,
    review_updated_at: row.review_updated_at as string,
    source_ref: row.source_ref as string,
    content_visible: contentVisible,
    title: contentVisible ? row.title as string : null,
    summary: contentVisible ? row.summary as string : null,
    readback_verified: true,
    persistence_verified: hasPersistenceClaim,
    persisted_memory_item_id: persistedMemoryItemId,
    canonical_memory_written: canonicalMemoryWritten,
    canonical_memory_item_id: canonicalMemoryWritten
      ? persistedMemoryItemId
      : null,
    canonical_eligible: canonicalEligible,
    canonical_state: canonicalState,
    retrieval_does_not_grant_authority: true,
  };
}

// Fixed parameter-bound SELECT only. The candidate, review and optional persisted
// item are scoped within the same statement as the current workload/project grant.
export async function readCandidateReceiptWith(
  tx: any,
  input: CandidateReceiptInput,
) {
  if (!validCandidateReceiptInput(input)) {
    throw new Error("CANDIDATE_READ_DENIED");
  }
  const p = input.principal;
  const rows = await tx`
    select c.id::text, c.user_id::text, c.namespace, c.title, c.summary,
      c.status, c.requires_review, c.raw_excerpt, c.source, c.source_ref, c.sensitivity,
      to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
      c.metadata->>'project_id' as project_id, c.metadata->>'project_key' as project_key,
      c.metadata->>'proof_stage' as proof_stage, c.metadata->>'evidence_kind' as evidence_kind,
      c.metadata->>'intake_kind' as intake_kind, c.metadata->>'idempotency_key' as idempotency_key,
      c.metadata->>'fingerprint' as fingerprint,
      c.metadata->>'correction_of' as correction_of,
      c.metadata->>'correction_expected_content_hash' as correction_expected_content_hash,
      c.metadata->>'correction_expected_version' as correction_expected_version,
      (c.metadata->'privacy_scan_passed' = 'true'::jsonb) as privacy_scan_passed,
      grant_row.allowed_record_types,
      r.id::text as review_item_id, r.user_id::text as review_user_id,
      r.namespace as review_namespace, r.status as review_status,
      r.normalized_text as review_normalized_text,
      r.requires_review as review_requires_review, r.candidate_type as review_candidate_type,
      r.source_ref as review_source_ref, r.fingerprint as review_fingerprint,
      r.request_hash as review_request_hash, r.append_only as review_append_only,
      r.proposed_operation as review_proposed_operation,
      r.audit_metadata->>'candidateId' as review_candidate_id,
      r.source_metadata->>'projectId' as review_project_id,
      r.source_metadata->>'projectKey' as review_project_key,
      r.source_metadata->>'correction_of' as review_correction_of,
      r.source_metadata->>'correction_expected_content_hash' as review_correction_expected_content_hash,
      r.source_metadata->>'correction_expected_version' as review_correction_expected_version,
      to_char(r.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as review_updated_at,
      r.persistence_status as review_persistence_status,
      to_char(r.persisted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as review_persisted_at,
      r.persistence_execution_metadata->>'memoryItemId' as review_persisted_memory_item_id,
      r.persistence_execution_metadata->>'projectId' as review_persistence_project_id,
      m.id::text as linked_memory_item_id, m.user_id::text as linked_memory_user_id,
      m.namespace::text as linked_memory_namespace, m.project_id::text as linked_memory_project_id,
      m.source_summary as linked_memory_source_ref,
      m.metadata->>'reviewItemId' as linked_memory_review_item_id,
      m.metadata->>'candidateId' as linked_memory_candidate_id,
      m.metadata->>'reviewDecisionId' as linked_memory_review_decision_id,
      m.canon_status::text as linked_memory_canon_status,
      m.record_type as linked_memory_record_type, m.is_active as linked_memory_is_active,
      m.approved_by as linked_memory_approved_by,
      to_char(m.approved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as linked_memory_approved_at,
      to_char(m.revoked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as linked_memory_revoked_at,
      to_char(m.superseded_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as linked_memory_superseded_at,
      m.superseded_by::text as linked_memory_superseded_by
    from pandora_memory_native.memory_capture_candidates c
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
    left join pandora_memory_native.memory_review_queue_items r
      on r.user_id = c.user_id and r.namespace = c.namespace and r.source_ref = c.source_ref
      and r.audit_metadata->>'candidateId' = c.id::text
      and r.source_metadata->>'projectId' = project.id::text
      and r.source_metadata->>'projectKey' = project.project_key
    left join pandora_memory_native.memory_items m
      on m.id::text = r.persistence_execution_metadata->>'memoryItemId'
      and m.user_id = principal.memory_user_id and m.namespace::text = ${input.namespace}
      and m.project_id = project.id
    where c.id = ${input.candidateId}::uuid and c.user_id = principal.memory_user_id
      and c.namespace = ${input.namespace}
      and c.metadata->>'project_id' = project.id::text and c.metadata->>'project_key' = project.project_key
    limit 2`;
  return sanitizeCandidateReceiptRows(rows, input);
}

type ReceiptClient = {
  from: (table: string) => any;
  readCandidateReceipt?: (
    input: CandidateReceiptInput,
  ) => Promise<{ data: unknown; error: unknown }>;
};
const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

export async function resolveInspectionScope(
  body: JsonRecord,
  principal: CandidateReadScope["principal"],
  client: Pick<ReceiptClient, "from">,
  requireProposalGrant: boolean,
): Promise<
  | {
    ok: true;
    scope: CandidateReadScope;
    canPropose: boolean;
    allowedRecordTypes: string[];
  }
  | { ok: false; response: Response }
> {
  const denied = (
    error: string,
    status: number,
  ): { ok: false; response: Response } => ({
    ok: false,
    response: respond({ ok: false, error }, status),
  });
  if (!principal.is_active || !principal.scopes?.includes("memory:read")) {
    return denied("scope_not_allowed", 403);
  }
  const namespace = body.namespace;
  if (namespace !== "real_life" && namespace !== "au") {
    return denied("namespace_required", 400);
  }
  if (!principal.allowed_namespaces?.includes(namespace)) {
    return denied("namespace_not_allowed", 403);
  }
  const projectKey = typeof body.project_key === "string"
    ? body.project_key.trim()
    : "";
  const projectId = typeof body.project_id === "string"
    ? body.project_id.trim().toLowerCase()
    : "";
  if (
    (!projectKey && !projectId) ||
    (projectKey && !PROJECT_KEY.test(projectKey)) ||
    (body.project_key != null && !projectKey) ||
    (body.project_id != null && (!projectId || !UUID.test(projectId)))
  ) {
    return denied("project_identity_invalid", 400);
  }
  let projects = client.from("pandora_projects").select(
    "id,project_key,memory_namespace,lifecycle_status",
  )
    .eq("memory_namespace", namespace).eq("lifecycle_status", "active");
  if (projectKey) projects = projects.eq("project_key", projectKey);
  if (projectId) projects = projects.eq("id", projectId);
  const projectResult = await projects.maybeSingle();
  if (projectResult.error) return denied("project_lookup_failed", 503);
  const project = projectResult.data;
  if (
    !project || !UUID.test(project.id) ||
    !PROJECT_KEY.test(project.project_key) ||
    project.memory_namespace !== namespace ||
    project.lifecycle_status !== "active" ||
    (projectKey && project.project_key !== projectKey) ||
    (projectId && project.id !== projectId)
  ) {
    return denied("project_not_allowed", 403);
  }
  const grantResult = await client.from("pandora_project_grants")
    .select("project_id,allowed_record_types,can_propose").eq(
      "principal_key",
      PRINCIPAL_KEY,
    )
    .eq("project_id", project.id).eq("environment", principal.environment)
    .eq("is_active", true).eq("can_read", true).is("revoked_at", null)
    .maybeSingle();
  if (grantResult.error) return denied("project_grant_lookup_failed", 503);
  const grant = grantResult.data;
  if (
    !grant || grant.project_id !== project.id ||
    grant.can_read === false || grant.is_active === false ||
    grant.revoked_at != null ||
    (grant.principal_key !== undefined &&
      grant.principal_key !== PRINCIPAL_KEY) ||
    (grant.environment !== undefined &&
      grant.environment !== principal.environment)
  ) {
    return denied("project_not_allowed", 403);
  }
  if (requireProposalGrant && grant.can_propose !== true) {
    return denied("proposed_not_allowed", 403);
  }
  const scope = {
    principal,
    namespace,
    projectId: project.id,
    projectKey: project.project_key,
  };
  if (!validCandidateReadScope(scope)) return denied("scope_not_allowed", 403);
  return {
    ok: true,
    scope,
    canPropose: grant.can_propose === true,
    allowedRecordTypes: Array.isArray(grant.allowed_record_types)
      ? grant.allowed_record_types.filter((value: unknown): value is string =>
        typeof value === "string"
      )
      : [],
  };
}

export async function inspectCandidate(
  body: JsonRecord,
  principal: CandidateReadScope["principal"],
  client: ReceiptClient,
): Promise<Response> {
  const allowed = new Set([
    "action",
    "namespace",
    "project_id",
    "project_key",
    "candidate_id",
    "expected_fingerprint",
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return respond({ ok: false, error: "unexpected_field" }, 400);
  }
  if (
    typeof body.candidate_id !== "string" || !UUID.test(body.candidate_id) ||
    (body.expected_fingerprint !== undefined &&
      (typeof body.expected_fingerprint !== "string" ||
        !SHA256.test(body.expected_fingerprint)))
  ) {
    return respond({ ok: false, error: "candidate_identity_invalid" }, 400);
  }
  const resolved = await resolveInspectionScope(body, principal, client, true);
  if (!resolved.ok) return resolved.response;
  if (typeof client.readCandidateReceipt !== "function") {
    return respond({ ok: false, error: "candidate_read_unavailable" }, 503);
  }
  const { namespace, projectId, projectKey } = resolved.scope;
  const input = {
    ...resolved.scope,
    candidateId: body.candidate_id.toLowerCase(),
  };
  if (!validCandidateReceiptInput(input)) {
    return respond({ ok: false, error: "scope_not_allowed" }, 403);
  }
  const result = await client.readCandidateReceipt(input);
  if (result.error) {
    return respond({ ok: false, error: "candidate_read_unavailable" }, 503);
  }
  if (result.data === null) {
    return respond({
      ok: true,
      found: false,
      schema_version: "memory.candidate-receipt.v1",
      namespace,
      project_id: projectId,
      project_key: projectKey,
      candidate_id: input.candidateId,
      readback_verified: false,
      canonical_memory_written: false,
      retrieval_does_not_grant_authority: true,
    });
  }
  const receipt = result.data;
  const hasReceiptCorrection = record(receipt) && [
    receipt.correction_of,
    receipt.correction_expected_content_hash,
    receipt.correction_expected_version,
  ].some((value) => value !== undefined);
  if (
    !record(receipt) ||
    receipt.schema_version !== "memory.candidate-receipt.v1" ||
    receipt.candidate_id !== input.candidateId ||
    receipt.namespace !== namespace ||
    receipt.project_id !== projectId || receipt.project_key !== projectKey ||
    typeof receipt.fingerprint !== "string" ||
    !SHA256.test(receipt.fingerprint) ||
    receipt.fingerprint_basis !== "persisted_candidate_and_review" ||
    receipt.readback_verified !== true ||
    receipt.retrieval_does_not_grant_authority !== true ||
    typeof receipt.status !== "string" ||
    !REVIEW_STATUSES.has(receipt.status) ||
    typeof receipt.candidate_status !== "string" ||
    !/^[a-z_]{1,48}$/.test(receipt.candidate_status) ||
    typeof receipt.proof_stage !== "string" ||
    !STAGES.has(receipt.proof_stage) ||
    typeof receipt.evidence_kind !== "string" ||
    !KINDS.has(receipt.evidence_kind) ||
    !timestamp(receipt.created_at) || !timestamp(receipt.review_updated_at) ||
    !text(receipt.source_ref, 300) ||
    (hasReceiptCorrection &&
      (typeof receipt.correction_of !== "string" ||
        !UUID.test(receipt.correction_of) ||
        typeof receipt.correction_expected_content_hash !== "string" ||
        !SHA256.test(receipt.correction_expected_content_hash) ||
        !Number.isSafeInteger(receipt.correction_expected_version) ||
        Number(receipt.correction_expected_version) < 1 ||
        Number(receipt.correction_expected_version) > MAX_LIFECYCLE_VERSION)) ||
    typeof receipt.review_item_id !== "string" ||
    !UUID.test(receipt.review_item_id) ||
    typeof receipt.canonical_memory_written !== "boolean" ||
    typeof receipt.canonical_eligible !== "boolean" ||
    typeof receipt.persistence_verified !== "boolean" ||
    typeof receipt.content_visible !== "boolean" ||
    (receipt.content_visible
      ? !text(receipt.title, 200) || !text(receipt.summary, 1800)
      : receipt.title !== null || receipt.summary !== null) ||
    (String(receipt.status).startsWith("blocked_") &&
      receipt.content_visible !== false) ||
    (receipt.canonical_eligible &&
      (!receipt.canonical_memory_written || !receipt.persistence_verified)) ||
    ![
      "not_persisted",
      "current",
      "unapproved",
      "superseded",
      "revoked",
      "not_retrievable",
    ].includes(String(receipt.canonical_state)) ||
    (receipt.canonical_eligible !== (receipt.canonical_state === "current")) ||
    (receipt.canonical_memory_written && (!receipt.persistence_verified ||
      receipt.canonical_memory_item_id !== receipt.persisted_memory_item_id)) ||
    (receipt.persistence_verified &&
      (typeof receipt.persisted_memory_item_id !== "string" ||
        !UUID.test(receipt.persisted_memory_item_id))) ||
    (receipt.persistence_verified &&
      !["approved_for_append", "archived"].includes(receipt.status)) ||
    (!receipt.persistence_verified &&
      (receipt.persisted_memory_item_id !== null ||
        receipt.canonical_memory_item_id !== null)) ||
    (!receipt.canonical_memory_written &&
      receipt.canonical_memory_item_id !== null) ||
    JSON.stringify(receipt).length > 6000
  ) {
    return respond({ ok: false, error: "candidate_read_unavailable" }, 503);
  }
  if (
    body.expected_fingerprint !== undefined &&
    body.expected_fingerprint !== receipt.fingerprint
  ) {
    return respond({ ok: false, error: "candidate_fingerprint_mismatch" }, 409);
  }
  // Copy only the fixed receipt projection: adapter additions are not a new API.
  const keys = [
    "schema_version",
    "candidate_id",
    "review_item_id",
    "namespace",
    "project_id",
    "project_key",
    "fingerprint",
    "fingerprint_basis",
    "status",
    "candidate_status",
    "proof_stage",
    "evidence_kind",
    "correction_of",
    "correction_expected_content_hash",
    "correction_expected_version",
    "created_at",
    "review_updated_at",
    "source_ref",
    "content_visible",
    "title",
    "summary",
    "readback_verified",
    "persistence_verified",
    "persisted_memory_item_id",
    "canonical_memory_written",
    "canonical_memory_item_id",
    "canonical_eligible",
    "canonical_state",
    "retrieval_does_not_grant_authority",
  ];
  return respond({
    ok: true,
    found: true,
    ...Object.fromEntries(keys.map((key) => [key, receipt[key]])),
  });
}
