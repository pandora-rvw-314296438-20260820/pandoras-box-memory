import { resolveInspectionScope } from "./candidate-receipt.ts";
import {
  type CandidateReadScope,
  validCandidateReadScope,
} from "./proposed-candidate-read.ts";

type JsonRecord = Record<string, unknown>;
export type RecordReadInput = CandidateReadScope & { recordId: string };
const PRINCIPAL_KEY = "pandora-mcpmaster-production";
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_LIFECYCLE_VERSION = 2147483647;
const encoder = new TextEncoder();
const record = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const timestamp = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 64 &&
  Number.isFinite(Date.parse(value));
const boundedUtf8 = (value: string, maxBytes: number) => {
  let result = "";
  let bytes = 0;
  for (const character of value) {
    const size = encoder.encode(character).byteLength;
    if (bytes + size > maxBytes) break;
    result += character;
    bytes += size;
  }
  return { text: result, bytes };
};
export const validRecordReadInput = (input: RecordReadInput): boolean =>
  validCandidateReadScope(input) && UUID.test(input.recordId);

export function sanitizeRecordRows(rows: unknown, input: RecordReadInput) {
  if (!validRecordReadInput(input) || !Array.isArray(rows) || rows.length > 1) {
    throw new Error("RECORD_READ_INVALID");
  }
  const row = rows[0];
  if (!row) return null;
  if (
    !record(row) || row.id !== input.recordId ||
    row.user_id !== input.principal.memory_user_id ||
    row.namespace !== input.namespace || row.project_id !== input.projectId ||
    row.project_key !== input.projectKey ||
    !Array.isArray(row.allowed_record_types) ||
    !row.allowed_record_types.includes(row.record_type) ||
    row.is_active !== true || row.revoked_at != null ||
    row.superseded_at != null || row.superseded_by != null ||
    !["hard_canon", "soft_canon"].includes(String(row.canon_status)) ||
    typeof row.approved_by !== "string" || !row.approved_by.trim() ||
    !timestamp(row.approved_at) ||
    typeof row.title !== "string" || row.title.length > 800 ||
    typeof row.body !== "string" || row.body.length > 64000 ||
    !Number.isSafeInteger(Number(row.body_byte_length)) ||
    Number(row.body_byte_length) < encoder.encode(row.body).byteLength ||
    !timestamp(row.created_at) || !timestamp(row.updated_at)
  ) {
    throw new Error("RECORD_READ_INVALID");
  }
  const contentHash =
    typeof row.content_hash === "string" && SHA256.test(row.content_hash)
      ? row.content_hash
      : null;
  const versionText = typeof row.lifecycle_version === "number"
    ? String(row.lifecycle_version)
    : row.lifecycle_version;
  const version =
    typeof versionText === "string" && /^[1-9][0-9]{0,14}$/.test(versionText) &&
      Number.isSafeInteger(Number(versionText)) &&
      Number(versionText) <= MAX_LIFECYCLE_VERSION
      ? Number(versionText)
      : null;
  const correctionMetadataReady = contentHash !== null && version !== null;
  const boundedBody = boundedUtf8(row.body, 16000);
  const bodyTruncated = Number(row.body_byte_length) > boundedBody.bytes;
  const provenance: JsonRecord = {};
  if (record(row.provenance)) {
    for (
      const [key, maxBytes] of [["sourceType", 96], ["sourceLocator", 1000], [
        "semanticSource",
        96,
      ]] as const
    ) {
      const value = row.provenance[key];
      if (typeof value === "string") {
        provenance[key] = boundedUtf8(value, maxBytes).text;
      }
    }
    if (timestamp(row.provenance.observedAt)) {
      provenance.observedAt = row.provenance.observedAt;
    }
  }
  return {
    schema_version: "memory.record-read.v1",
    record_id: input.recordId,
    namespace: input.namespace,
    project_id: input.projectId,
    project_key: input.projectKey,
    record_type: row.record_type,
    memory_type: row.memory_type,
    title: boundedUtf8(row.title, 800).text,
    body: boundedBody.text,
    body_truncated: bodyTruncated,
    original_body_bytes: Number(row.body_byte_length),
    provenance,
    content_hash: contentHash,
    lifecycle_version: version,
    canon_status: row.canon_status,
    canonical_eligible: true,
    approved_at: row.approved_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    correction_metadata_ready: correctionMetadataReady,
    correction_ready: correctionMetadataReady && !bodyTruncated &&
      row.can_propose === true && row.can_write === true &&
      input.principal.scopes.includes("memory:write"),
    correction_unavailable_reason: !correctionMetadataReady
      ? "lifecycle_metadata_unavailable"
      : bodyTruncated
      ? "record_body_truncated"
      : row.can_propose !== true || row.can_write !== true ||
          !input.principal.scopes.includes("memory:write")
      ? "proposal_scope_not_allowed"
      : null,
    history_supported: false,
    successor_resolution_supported: false,
    retrieval_does_not_grant_authority: true,
  };
}

/** Current, approved, exact ID only. No history fallback or successor inference. */
export async function readRecordWith(tx: any, input: RecordReadInput) {
  if (!validRecordReadInput(input)) throw new Error("RECORD_READ_DENIED");
  const p = input.principal;
  const rows = await tx`
    select m.id::text, m.user_id::text, m.namespace::text, m.project_id::text,
      project.project_key, grant_row.allowed_record_types, grant_row.can_propose,
      ('memory:write' = any(principal.scopes)) as can_write,
      m.record_type, m.memory_type::text, left(m.title,200) as title,
      left(m.body,16000) as body, octet_length(m.body) as body_byte_length,
      jsonb_strip_nulls(jsonb_build_object(
        'sourceType',left(m.provenance->>'sourceType',96),
        'sourceLocator',left(m.provenance->>'sourceLocator',1000),
        'semanticSource',left(m.provenance->>'semanticSource',96),
        'observedAt',left(m.provenance->>'observedAt',64))) as provenance,
      m.content_hash, to_jsonb(m)->>'lifecycle_version' as lifecycle_version,
      m.canon_status::text, m.is_active, m.approved_by,
      to_char(m.approved_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as approved_at,
      to_char(m.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
      to_char(m.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_at,
      m.revoked_at, m.superseded_at, m.superseded_by::text
    from pandora_memory_native.memory_items m
    join pandora_memory_native.pandora_projects project
      on project.id = ${input.projectId}::uuid and project.project_key = ${input.projectKey}
      and project.memory_namespace = ${input.namespace} and project.lifecycle_status = 'active'
    join pandora_memory_native.pandora_project_grants grant_row
      on grant_row.project_id = project.id and grant_row.principal_key = ${PRINCIPAL_KEY}
      and grant_row.environment = ${p.environment} and grant_row.is_active
      and grant_row.can_read and grant_row.revoked_at is null
    join pandora_memory_native.pandora_service_principals principal
      on principal.principal_key = ${PRINCIPAL_KEY} and principal.is_active
      and principal.memory_user_id = ${p.memory_user_id}::uuid and principal.environment = ${p.environment}
      and principal.issuer = ${p.issuer} and principal.audience = ${p.audience}
      and principal.subject = ${p.subject} and principal.owner_id = ${p.owner_id}
      and principal.project_id = ${p.project_id} and principal.project_name = ${p.project_name}
      and 'memory:read' = any(principal.scopes) and ${input.namespace} = any(principal.allowed_namespaces)
    where m.id = ${input.recordId}::uuid and m.user_id = principal.memory_user_id
      and m.namespace::text = ${input.namespace} and m.project_id = project.id
      and m.record_type = any(grant_row.allowed_record_types)
      and m.is_active and m.approved_by is not null and m.approved_at is not null
      and m.canon_status::text in ('hard_canon','soft_canon')
      and m.revoked_at is null and m.superseded_at is null and m.superseded_by is null
    limit 2`;
  return sanitizeRecordRows(rows, input);
}

type RecordClient = {
  from: (table: string) => any;
  readRecord?: (
    input: RecordReadInput,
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

export async function inspectRecord(
  body: JsonRecord,
  principal: CandidateReadScope["principal"],
  client: RecordClient,
) {
  const allowed = new Set([
    "action",
    "namespace",
    "project_id",
    "project_key",
    "record_id",
    "expected_content_hash",
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return respond({ ok: false, error: "unexpected_field" }, 400);
  }
  if (
    typeof body.record_id !== "string" || !UUID.test(body.record_id) ||
    (body.expected_content_hash !== undefined &&
      (typeof body.expected_content_hash !== "string" ||
        !SHA256.test(body.expected_content_hash)))
  ) {
    return respond({ ok: false, error: "record_identity_invalid" }, 400);
  }
  const resolved = await resolveInspectionScope(body, principal, client, false);
  if (!resolved.ok) return resolved.response;
  if (typeof client.readRecord !== "function") {
    return respond({ ok: false, error: "record_read_unavailable" }, 503);
  }
  const input = { ...resolved.scope, recordId: body.record_id.toLowerCase() };
  const result = await client.readRecord(input);
  if (result.error) {
    return respond({ ok: false, error: "record_read_unavailable" }, 503);
  }
  if (result.data === null) {
    return respond({
      ok: true,
      found: false,
      schema_version: "memory.record-read.v1",
      namespace: input.namespace,
      project_id: input.projectId,
      project_key: input.projectKey,
      record_id: input.recordId,
      history_supported: false,
      successor_resolution_supported: false,
      retrieval_does_not_grant_authority: true,
    });
  }
  const item = result.data;
  if (
    !record(item) || item.schema_version !== "memory.record-read.v1" ||
    item.record_id !== input.recordId || item.namespace !== input.namespace ||
    item.project_id !== input.projectId ||
    item.project_key !== input.projectKey ||
    typeof item.record_type !== "string" ||
    !resolved.allowedRecordTypes.includes(item.record_type) ||
    typeof item.memory_type !== "string" ||
    !/^[a-z][a-z0-9_]{0,63}$/.test(item.memory_type) ||
    item.canonical_eligible !== true ||
    item.retrieval_does_not_grant_authority !== true ||
    !["hard_canon", "soft_canon"].includes(String(item.canon_status)) ||
    typeof item.body !== "string" ||
    encoder.encode(item.body).byteLength > 16000 ||
    typeof item.title !== "string" ||
    encoder.encode(item.title).byteLength > 800 ||
    !timestamp(item.approved_at) || !timestamp(item.created_at) ||
    !timestamp(item.updated_at) ||
    (item.content_hash !== null &&
      (typeof item.content_hash !== "string" ||
        !SHA256.test(item.content_hash))) ||
    (item.lifecycle_version !== null &&
      (!Number.isSafeInteger(item.lifecycle_version) ||
        Number(item.lifecycle_version) < 1 ||
        Number(item.lifecycle_version) > MAX_LIFECYCLE_VERSION)) ||
    typeof item.correction_ready !== "boolean" ||
    typeof item.correction_metadata_ready !== "boolean" ||
    typeof item.body_truncated !== "boolean" ||
    !Number.isSafeInteger(item.original_body_bytes) ||
    Number(item.original_body_bytes) < encoder.encode(item.body).byteLength ||
    item.body_truncated !==
      (Number(item.original_body_bytes) >
        encoder.encode(item.body).byteLength) ||
    (item.correction_ready && item.body_truncated) ||
    (item.correction_ready &&
      (!item.correction_metadata_ready || !resolved.canPropose ||
        !principal.scopes.includes("memory:write"))) ||
    (item.correction_metadata_ready &&
      (typeof item.content_hash !== "string" ||
        !SHA256.test(item.content_hash) ||
        !Number.isSafeInteger(item.lifecycle_version) ||
        Number(item.lifecycle_version) < 1 ||
        Number(item.lifecycle_version) > MAX_LIFECYCLE_VERSION)) ||
    item.history_supported !== false ||
    item.successor_resolution_supported !== false ||
    encoder.encode(JSON.stringify(item)).byteLength > 22000
  ) {
    return respond({ ok: false, error: "record_read_unavailable" }, 503);
  }
  if (
    body.expected_content_hash !== undefined &&
    body.expected_content_hash !== item.content_hash
  ) {
    return respond({ ok: false, error: "record_content_hash_mismatch" }, 409);
  }
  const keys = [
    "schema_version",
    "record_id",
    "namespace",
    "project_id",
    "project_key",
    "record_type",
    "memory_type",
    "title",
    "body",
    "body_truncated",
    "original_body_bytes",
    "provenance",
    "content_hash",
    "lifecycle_version",
    "canon_status",
    "canonical_eligible",
    "approved_at",
    "created_at",
    "updated_at",
    "correction_metadata_ready",
    "correction_ready",
    "correction_unavailable_reason",
    "history_supported",
    "successor_resolution_supported",
    "retrieval_does_not_grant_authority",
  ];
  const provenance: JsonRecord = {};
  if (record(item.provenance)) {
    for (
      const [key, maxBytes] of [["sourceType", 96], ["sourceLocator", 1000], [
        "semanticSource",
        96,
      ]] as const
    ) {
      const value = item.provenance[key];
      if (typeof value === "string") {
        provenance[key] = boundedUtf8(value, maxBytes).text;
      }
    }
    if (timestamp(item.provenance.observedAt)) {
      provenance.observedAt = item.provenance.observedAt;
    }
  }
  return respond({
    ok: true,
    found: true,
    ...Object.fromEntries(keys.map((key) => [key, item[key]])),
    provenance,
  });
}
