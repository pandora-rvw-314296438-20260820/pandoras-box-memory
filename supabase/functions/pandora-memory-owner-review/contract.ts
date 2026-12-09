import { privacyTextReason } from "./privacy.ts";
export type JsonRecord = Record<string, unknown>;
export type OwnerAction =
  | "read_review_snapshot"
  | "review_candidate"
  | "read_review_receipt";
export type Principal = {
  issuer: string;
  audience: string;
  subject: string;
  owner_id: string;
  project_id: string;
  project_name: string;
  environment: string;
  memory_user_id: string;
  allowed_namespaces: string[];
  scopes: string[];
  is_active: boolean;
};
export type OwnerRequest = {
  action: OwnerAction;
  namespace: "real_life" | "au";
  project_id?: string;
  project_key?: string;
  candidate_id?: string;
  review_item_id?: string;
  idempotency_key?: string;
  decision?: "approve" | "reject" | "needs_clarification";
  expected_fingerprint?: string;
  expected_snapshot_sha256?: string;
  expected_review_version?: number;
  reason?: string;
  record_type?: "fact" | "outcome";
  confidence?: number;
};
export const OWNER_AUTH_ISSUER =
  "https://ezevdupejriywcwqaskl.supabase.co/auth/v1";
export const OWNER_ORGANIZATION_ID = "2270b266-59da-4c39-bfd9-9f8d08352af0";
export const SCHEMA_VERSION = "memory.owner-review-transport.v1";
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{16,160}$/;
const MAX_VERSION = 2147483647;
const encoder = new TextEncoder();
export const isRecord = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const timestamp = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 64 &&
  Number.isFinite(Date.parse(value));
export const boundedJson = (value: unknown, maxBytes: number) =>
  encoder.encode(JSON.stringify(value)).byteLength <= maxBytes;
const hasOnly = (value: JsonRecord, keys: string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const validVersion = (value: unknown, min = 0) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min &&
  value <= MAX_VERSION;

export function parseOwnerRequest(value: unknown): OwnerRequest | null {
  if (
    !isRecord(value) || typeof value.action !== "string" ||
    !["read_review_snapshot", "review_candidate", "read_review_receipt"]
      .includes(value.action)
  ) return null;
  const common = ["action", "namespace", "project_id", "project_key"];
  const action = value.action as OwnerAction;
  const allowed = action === "read_review_snapshot"
    ? [...common, "candidate_id", "review_item_id"]
    : action === "read_review_receipt"
    ? [...common, "idempotency_key"]
    : [
      ...common,
      "candidate_id",
      "review_item_id",
      "decision",
      "expected_fingerprint",
      "expected_snapshot_sha256",
      "expected_review_version",
      "idempotency_key",
      "reason",
      "record_type",
      "confidence",
    ];
  if (
    !hasOnly(value, allowed) ||
    typeof value.namespace !== "string" ||
    !["real_life", "au"].includes(value.namespace) ||
    (value.project_id === undefined && value.project_key === undefined) ||
    (value.project_id !== undefined &&
      (typeof value.project_id !== "string" || !UUID.test(value.project_id))) ||
    (value.project_key !== undefined &&
      (typeof value.project_key !== "string" ||
        !/^[a-z0-9][a-z0-9._-]{1,95}$/.test(value.project_key)))
  ) return null;
  if (
    action !== "read_review_receipt" &&
    (typeof value.candidate_id !== "string" || !UUID.test(value.candidate_id) ||
      typeof value.review_item_id !== "string" ||
      !UUID.test(value.review_item_id))
  ) return null;
  if (
    action !== "read_review_snapshot" &&
    (typeof value.idempotency_key !== "string" ||
      !IDEMPOTENCY_KEY.test(value.idempotency_key))
  ) return null;
  if (action === "review_candidate") {
    if (
      typeof value.decision !== "string" ||
      !["approve", "reject", "needs_clarification"].includes(
        value.decision,
      ) ||
      typeof value.expected_fingerprint !== "string" ||
      !HASH.test(value.expected_fingerprint) ||
      typeof value.expected_snapshot_sha256 !== "string" ||
      !HASH.test(value.expected_snapshot_sha256) ||
      !validVersion(value.expected_review_version) ||
      typeof value.reason !== "string" || value.reason.trim().length < 8 ||
      value.reason.trim().length > 2000 ||
      privacyTextReason(value.reason) !== null
    ) return null;
    if (value.decision === "approve") {
      if (
        typeof value.record_type !== "string" ||
        !["fact", "outcome"].includes(value.record_type) ||
        typeof value.confidence !== "number" ||
        !Number.isFinite(value.confidence) || value.confidence < 0 ||
        value.confidence > 1
      ) return null;
    } else if (
      value.record_type !== undefined || value.confidence !== undefined
    ) return null;
  }
  return {
    ...value,
    ...(value.project_id
      ? { project_id: String(value.project_id).toLowerCase() }
      : {}),
    ...(value.candidate_id
      ? { candidate_id: String(value.candidate_id).toLowerCase() }
      : {}),
    ...(value.review_item_id
      ? { review_item_id: String(value.review_item_id).toLowerCase() }
      : {}),
    ...(typeof value.reason === "string"
      ? { reason: value.reason.trim() }
      : {}),
  } as OwnerRequest;
}

export type VerifiedOwner = {
  ok: true;
  auth_issuer: typeof OWNER_AUTH_ISSUER;
  auth_subject: string;
  organization_id: typeof OWNER_ORGANIZATION_ID;
  role: "owner";
  verified_at: string;
  authentication: "legacy_chatgpt_migration" | "dedicated_oauth";
};
export function validVerifiedOwner(
  value: unknown,
  now = Date.now(),
): value is VerifiedOwner {
  if (
    !isRecord(value) ||
    !hasOnly(value, [
      "ok",
      "auth_issuer",
      "auth_subject",
      "organization_id",
      "role",
      "verified_at",
      "authentication",
    ])
  ) return false;
  return value.ok === true && value.auth_issuer === OWNER_AUTH_ISSUER &&
    typeof value.auth_subject === "string" && UUID.test(value.auth_subject) &&
    value.organization_id === OWNER_ORGANIZATION_ID && value.role === "owner" &&
    timestamp(value.verified_at) &&
    Date.parse(value.verified_at) >= now - 300_000 &&
    Date.parse(value.verified_at) <= now + 60_000 &&
    typeof value.authentication === "string" &&
    ["legacy_chatgpt_migration", "dedicated_oauth"].includes(
      value.authentication,
    );
}

export type ResolvedOwnerScope = {
  projectId: string;
  projectKey: string;
  namespace: string;
};
export function validResolvedScope(
  value: unknown,
  input: OwnerRequest,
): value is ResolvedOwnerScope {
  return isRecord(value) && typeof value.projectId === "string" &&
    UUID.test(value.projectId) &&
    typeof value.projectKey === "string" &&
    /^[a-z0-9][a-z0-9._-]{1,95}$/.test(value.projectKey) &&
    value.namespace === input.namespace &&
    (input.project_id === undefined || value.projectId === input.project_id) &&
    (input.project_key === undefined || value.projectKey === input.project_key);
}

export function sqlReviewRequest(
  input: OwnerRequest,
  scope: ResolvedOwnerScope,
) {
  if (input.action !== "review_candidate") {
    throw new Error("OWNER_REQUEST_INVALID");
  }
  return {
    project_id: scope.projectId,
    namespace: scope.namespace,
    candidate_id: input.candidate_id,
    review_item_id: input.review_item_id,
    expected_fingerprint: input.expected_fingerprint,
    expected_snapshot_sha256: input.expected_snapshot_sha256,
    expected_review_version: input.expected_review_version,
    action: input.decision,
    idempotency_key: input.idempotency_key,
    reason: input.reason,
    ...(input.decision === "approve"
      ? { record_type: input.record_type, confidence: input.confidence }
      : {}),
  };
}

const RECEIPT_KEYS = [
  "ok",
  "receipt_id",
  "candidate_id",
  "review_item_id",
  "review_decision_id",
  "project_id",
  "namespace",
  "status",
  "memory_item_id",
  "content_hash",
  "lifecycle_version",
  "review_version",
  "correction_of",
  "canonical_memory_written",
  "idempotency_key",
  "idempotent_replay",
  "committed_at",
];
export function validOwnerReceipt(
  value: unknown,
  input: OwnerRequest,
  scope: ResolvedOwnerScope,
): value is JsonRecord {
  if (
    !isRecord(value) || !hasOnly(value, RECEIPT_KEYS) ||
    !boundedJson(value, 16384) ||
    value.ok !== true || value.project_id !== scope.projectId ||
    value.namespace !== scope.namespace ||
    value.idempotency_key !== input.idempotency_key ||
    typeof value.status !== "string" ||
    !["approved", "rejected", "needs_clarification"].includes(
      value.status,
    ) ||
    typeof value.idempotent_replay !== "boolean" ||
    !timestamp(value.committed_at) || !validVersion(value.review_version, 1) ||
    (value.correction_of !== null &&
      (typeof value.correction_of !== "string" ||
        !UUID.test(value.correction_of)))
  ) return false;
  for (
    const key of [
      "receipt_id",
      "candidate_id",
      "review_item_id",
      "review_decision_id",
    ]
  ) {
    if (typeof value[key] !== "string" || !UUID.test(value[key] as string)) {
      return false;
    }
  }
  if (
    input.action === "review_candidate" &&
    (value.candidate_id !== input.candidate_id ||
      value.review_item_id !== input.review_item_id ||
      value.review_version !== input.expected_review_version! + 1 ||
      value.status !==
        (input.decision === "approve"
          ? "approved"
          : input.decision === "reject"
          ? "rejected"
          : "needs_clarification"))
  ) return false;
  if (value.canonical_memory_written !== (value.status === "approved")) {
    return false;
  }
  return value.canonical_memory_written
    ? typeof value.memory_item_id === "string" &&
      UUID.test(value.memory_item_id) &&
      typeof value.content_hash === "string" && HASH.test(value.content_hash) &&
      value.lifecycle_version === 1
    : value.memory_item_id === null && value.content_hash === null &&
      value.lifecycle_version === null && value.correction_of === null;
}

const SNAPSHOT_KEYS = [
  "candidate_id",
  "review_item_id",
  "memory_user_id",
  "project_id",
  "project_key",
  "namespace",
  "title",
  "summary",
  "source_ref",
  "fingerprint",
  "claim",
  "proof_stage",
  "evidence_kind",
  "evidence_refs",
  "provenance",
  "candidate_metadata",
  "review_evidence",
  "review_source",
  "review_status",
  "review_version",
  "candidate_status",
  "requires_review",
  "correction_of",
  "correction_expected_content_hash",
  "correction_expected_version",
  "snapshot_sha256",
];
export function validOwnerSnapshot(
  value: unknown,
  input: OwnerRequest,
  scope: ResolvedOwnerScope,
  principal: Principal,
): value is JsonRecord {
  return isRecord(value) && hasOnly(value, SNAPSHOT_KEYS) &&
    boundedJson(value, 33024) &&
    value.candidate_id === input.candidate_id &&
    value.review_item_id === input.review_item_id &&
    value.memory_user_id === principal.memory_user_id &&
    value.project_id === scope.projectId &&
    value.project_key === scope.projectKey &&
    value.namespace === scope.namespace &&
    typeof value.fingerprint === "string" && HASH.test(value.fingerprint) &&
    typeof value.snapshot_sha256 === "string" &&
    HASH.test(value.snapshot_sha256) &&
    validVersion(value.review_version) && value.requires_review === true &&
    typeof value.title === "string" && value.title.length > 0 &&
    value.title.length <= 200 &&
    typeof value.summary === "string" && value.summary.length > 0 &&
    value.summary.length <= 1800 &&
    typeof value.claim === "string" && value.claim.length > 0 &&
    value.claim.length <= 1000 &&
    typeof value.proof_stage === "string" &&
    ["documented", "implemented", "tested", "deployed", "production_verified"]
      .includes(value.proof_stage) &&
    typeof value.evidence_kind === "string" &&
    [
      "owner_instruction",
      "verified_build",
      "verified_preview",
      "verified_publish",
      "verified_repair",
      "repeated_failure",
    ].includes(value.evidence_kind) &&
    typeof value.review_status === "string" &&
    [
      "pending_review",
      "needs_clarification",
      "blocked_namespace_mismatch",
      "blocked_sensitive",
      "blocked_policy",
      "approved_for_append",
      "rejected",
      "archived",
    ].includes(value.review_status) &&
    typeof value.candidate_status === "string" &&
    /^[a-z_]{1,48}$/.test(value.candidate_status) &&
    Array.isArray(value.evidence_refs) && value.evidence_refs.length >= 1 &&
    value.evidence_refs.length <= 20 &&
    isRecord(value.provenance) &&
    typeof value.source_ref === "string" && value.source_ref.length <= 300 &&
    isRecord(value.candidate_metadata) && isRecord(value.review_evidence) &&
    isRecord(value.review_source);
}
