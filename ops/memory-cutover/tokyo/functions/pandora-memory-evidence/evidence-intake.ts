type JsonRecord=Record<string,any>; type Principal=any; type AdminClient=any;
const PRINCIPAL_KEY="pandora-mcpmaster-production";
const isRecord=(x:unknown):x is JsonRecord=>typeof x==="object"&&x!==null&&!Array.isArray(x);
const errorCode=(e:any)=>String(e?.code??"");
const respond=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
const EVIDENCE_PROOF_STAGES = new Set([
  "documented",
  "implemented",
  "tested",
  "deployed",
  "production_verified",
]);
const EVIDENCE_KINDS = new Set([
  "verified_build",
  "verified_preview",
  "verified_publish",
  "verified_repair",
  "repeated_failure",
  "owner_instruction",
]);
const EVIDENCE_KIND_PROOF_STAGES: Record<string, Set<string>> = {
  verified_build: new Set(["tested", "deployed", "production_verified"]),
  verified_preview: new Set(["deployed", "production_verified"]),
  verified_publish: new Set(["production_verified"]),
  verified_repair: new Set(["tested", "deployed", "production_verified"]),
  repeated_failure: new Set(["tested", "deployed", "production_verified"]),
  owner_instruction: new Set(["documented"]),
};
const EVIDENCE_KIND_REQUIRED_TYPES: Record<string, string[]> = {
  verified_build: ["build_job", "project_version", "verification_run"],
  verified_preview: ["project_version", "preview_deployment", "verification_run"],
  verified_publish: ["project_version", "production_deployment", "verification_run"],
  verified_repair: ["repair_attempt", "project_version", "verification_run"],
  repeated_failure: ["failure_fingerprint", "failure_run"],
  owner_instruction: ["user_instruction"],
};
const evidenceKindRefsValid = (kind: string, refs: JsonRecord[]): boolean => {
  const required = EVIDENCE_KIND_REQUIRED_TYPES[kind];
  if (!required) return false;
  const types = new Set(refs.map((ref) => typeof ref.type === "string" ? ref.type : ""));
  if (!required.every((type) => types.has(type))) return false;
  // An owner instruction is documented source evidence, not an artifact outcome.
  if (kind === "owner_instruction") return true;
  if (kind === "repeated_failure") return refs.length >= 2;
  return refs.some((ref) => typeof ref.sha256 === "string" && EVIDENCE_SHA256_PATTERN.test(ref.sha256));
};
const EVIDENCE_SOURCE = "pandora-post-task";
const EVIDENCE_CANDIDATE_TYPE = "pandora_outcome";
const EVIDENCE_INTAKE_KIND = "pandora_evidence_candidate_v1";
const EVIDENCE_IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{16,160}$/;
const EVIDENCE_PROJECT_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const EVIDENCE_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVIDENCE_SHA40_PATTERN = /^[a-f0-9]{40}$/i;
const EVIDENCE_SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const EVIDENCE_ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const boundedEvidenceText = (
  value: unknown,
  max: number,
): string | null => {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > max) return null;
  return normalized;
};

const evidenceIsoTimestamp = (value: unknown): string | null => {
  const normalized = boundedEvidenceText(value, 64);
  if (!normalized || !EVIDENCE_ISO_TIMESTAMP_PATTERN.test(normalized)) return null;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? normalized : null;
};

const EVIDENCE_PRIVACY_SCAN_VERSION = "evidence_privacy_v3";
const EVIDENCE_PRIVACY_TEXT_LIMIT = 20_000;
const EVIDENCE_SECRET_FIELD_PATTERN = /^(?:password|passwd|passphrase|pwd|pin|secret|client_secret|secret_key|secret_access_key|aws_secret_access_key|aws_access_key_id|access_key_id|api_key|access_token|refresh_token|service_role|private_key|accountkey|sharedaccesssignature)$/i;
const EVIDENCE_DIRECT_IDENTIFIER_FIELD_PATTERN = /^(?:phone|phone_number|mobile|mobile_number|telephone|address|street_address|home_address|mailing_address|full_name|first_name|last_name|given_name|family_name|ssn|social_security_number|passport|passport_number|tax_id|bank_account|iban|card_number)$/i;

const normalizeEvidencePrivacyKey = (value: string): string =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

const decodeEvidencePrivacyText = (value: string): string => {
  let text = value
    .normalize("NFKC")
    .replace(/[\u200B-\u200F\u2060\uFEFF]/g, "");
  const decodeHex = (match: string, raw: string): string => {
    const code = Number.parseInt(raw, 16);
    return Number.isFinite(code) && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : match;
  };
  text = text
    .replace(/\\u\{?([0-9a-f]{4,6})\}?/gi, decodeHex)
    .replace(/\\x([0-9a-f]{2})/gi, decodeHex)
    .replace(/&#x([0-9a-f]{2,6});?/gi, decodeHex)
    .replace(/&#(\d{2,7});?/g, (match: string, raw: string) => {
      const code = Number.parseInt(raw, 10);
      return Number.isFinite(code) && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    })
    .replace(/&commat;/gi, "@")
    .replace(/&colon;/gi, ":");
  for (let depth = 0; depth < 2; depth += 1) {
    try {
      const decoded = decodeURIComponent(text);
      if (decoded === text) break;
      text = decoded;
    } catch {
      break;
    }
  }
  return text.slice(0, EVIDENCE_PRIVACY_TEXT_LIMIT);
};

const evidencePrivacyTextReason = (value: string): string | null => {
  const text = decodeEvidencePrivacyText(value);
  const checks: Array<[RegExp, string]> = [
    [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i, "direct_identifier_email"],
    [/(?:\+\d{1,3}[\s().-]*)?(?:\(?\d{2,4}\)?[\s.-]+)\d{3,4}[\s.-]+\d{3,4}\b/, "direct_identifier_phone"],
    [/\b(?:\+?63|0)9\d{9}\b/, "direct_identifier_phone"],
    [/\b(?:full[ _-]?name|first[ _-]?name|last[ _-]?name|given[ _-]?name|family[ _-]?name|name)\s*[:=]\s*["']?[A-Z][A-Z .'-]{2,80}/i, "direct_identifier_name"],
    [/\b(?:address|street[ _-]?address|home[ _-]?address|mailing[ _-]?address)\s*[:=]\s*[^,;\n]{5,160}/i, "direct_identifier_address"],
    [/\b\d{1,5}\s+[A-Z0-9.'-]+(?:\s+[A-Z0-9.'-]+){0,5}\s+(?:street|st|road|rd|avenue|ave|boulevard|blvd|drive|dr|lane|ln|court|ct|highway|hwy|barangay|brgy)\b/i, "direct_identifier_address"],
    [/\b\d{3}-\d{2}-\d{4}\b/, "direct_identifier_government"],
    [/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/, "direct_identifier_financial"],
    [/-----BEGIN (?:[A-Z0-9 -]+ )?PRIVATE KEY-----/i, "private_key_material"],
    [/\b(?:AKIA|ASIA|AIDA|AROA|AIPA|ANPA|ANVA)[A-Z0-9]{16}\b/, "cloud_credential_signature"],
    [/\bAIza[0-9A-Za-z_-]{35}\b/, "cloud_credential_signature"],
    [/\b(?:ghp|github_pat|glpat|sk|sbp|xox[baprs])_[A-Za-z0-9_-]{12,}\b/i, "credential_signature"],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, "jwt_signature"],
    [/\b(?:password|passwd|passphrase|pwd|client[_ -]?secret|secret[_ -]?(?:key|access[_ -]?key)|aws[_ -]?(?:secret[_ -]?access[_ -]?key|access[_ -]?key[_ -]?id)|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|service[_ -]?role|private[_ -]?key|accountkey|sharedaccesssignature)\s*[:=]\s*["']?(?!(?:true|false|null|none|redacted|masked)\b)[^\s"',;}{]{4,}/i, "secret_assignment"],
    [/https?:\/\/[^/\s:@]+:[^/\s@]{4,}@/i, "credential_in_url"],
    [/(?:^|\n)\s*```(?:[A-Za-z0-9_+.-]{0,32})[^\n]*\n[\s\S]{12,}?(?:\n\s*```|$)/m, "raw_source_code_block"],
    [/(?:^|\n)\s*(?:system|developer|assistant|user)\s*:\s*[^\n]{4,}\n(?:[\s\S]*?\n)?\s*(?:system|developer|assistant|user)\s*:\s*[^\n]{4,}/i, "prompt_transcript"],
    [/(?:^|\n)\s*(?:export\s+)?[A-Za-z][A-Za-z0-9_.-]{2,}\s*=\s*[^\n]{1,200}\n\s*(?:export\s+)?[A-Za-z][A-Za-z0-9_.-]{2,}\s*=\s*[^\n]{1,200}(?:\n|$)/, "env_config_dump"],
    [/\{\s*["'][A-Za-z_][A-Za-z0-9_.-]{1,64}["']\s*:\s*[^{}\n]{1,160},\s*(?:\n\s*)?["'][A-Za-z_][A-Za-z0-9_.-]{1,64}["']\s*:/, "env_config_dump"],
    [/(?:^|\n)\s*(?:import\s+.+\s+from\s+|export\s+(?:default\s+)?|(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(|class\s+[A-Za-z_$][\w$]*\b|def\s+[A-Za-z_]\w*\s*\()[^\n]{0,240}\n\s*(?:import\s+|export\s+|(?:const|let|var)\s+|return\b|if\s*\(|for\s*\(|while\s*\(|(?:async\s+)?function\s+|class\s+|def\s+|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\()/m, "raw_source_multiline"],
  ];
  for (const [pattern, reason] of checks) {
    if (pattern.test(text)) return reason;
  }
  return null;
};

const evidenceSensitiveReason = (value: unknown): string | null => {
  const visit = (entry: unknown, key: string | null = null): string | null => {
    if (key !== null) {
      const normalizedKey = normalizeEvidencePrivacyKey(key);
      if (EVIDENCE_SECRET_FIELD_PATTERN.test(normalizedKey)) {
        return "secret_field";
      }
      if (EVIDENCE_DIRECT_IDENTIFIER_FIELD_PATTERN.test(normalizedKey)) {
        return "direct_identifier_field";
      }
    }
    if (typeof entry === "string") {
      // This field is an exact UUID precondition, validated before scanning.
      // Numeric UUID groups must not be mistaken for a free-text phone number.
      if (key === "correction_of" && EVIDENCE_UUID_PATTERN.test(entry)) return null;
      return evidencePrivacyTextReason(entry);
    }
    if (Array.isArray(entry)) {
      for (const item of entry) {
        const reason = visit(item);
        if (reason) return reason;
      }
      return null;
    }
    if (isRecord(entry)) {
      for (const [childKey, childValue] of Object.entries(entry)) {
        const reason = visit(childValue, childKey);
        if (reason) return reason;
      }
    }
    return null;
  };
  return visit(value);
};

const evidenceSha256 = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const parseEvidenceRefs = (value: unknown): JsonRecord[] | null => {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) return null;
  const parsed: JsonRecord[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const allowed = new Set([
      "type",
      "ref",
      "sha256",
      "artifact_class",
      "observed_at",
    ]);
    if (Object.keys(item).some((key) => !allowed.has(key))) return null;
    const type = boundedEvidenceText(item.type, 64);
    const ref = boundedEvidenceText(item.ref, 512);
    if (!type || !ref) return null;
    const output: JsonRecord = { type, ref };
    if (item.sha256 !== undefined) {
      const digest = boundedEvidenceText(item.sha256, 64);
      if (!digest || !EVIDENCE_SHA256_PATTERN.test(digest)) return null;
      output.sha256 = digest.toLowerCase();
    }
    if (item.artifact_class !== undefined) {
      const artifactClass = boundedEvidenceText(item.artifact_class, 64);
      if (!artifactClass) return null;
      output.artifact_class = artifactClass;
    }
    if (item.observed_at !== undefined) {
      const observedAt = evidenceIsoTimestamp(item.observed_at);
      if (!observedAt) return null;
      output.observed_at = observedAt;
    }
    parsed.push(output);
  }
  return parsed;
};

const parseEvidenceProvenance = (value: unknown): JsonRecord | null => {
  if (!isRecord(value)) return null;
  const allowed = new Set([
    "source_type",
    "source_locator",
    "source_sha",
    "parent_sha",
    "observed_at",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return null;
  const sourceType = boundedEvidenceText(value.source_type, 64);
  const sourceLocator = boundedEvidenceText(value.source_locator, 512);
  const observedAt = evidenceIsoTimestamp(value.observed_at);
  if (!sourceType || !sourceLocator || !observedAt) return null;

  const output: JsonRecord = {
    source_type: sourceType,
    source_locator: sourceLocator,
    observed_at: observedAt,
  };
  if (value.source_sha !== undefined) {
    const sourceSha = boundedEvidenceText(value.source_sha, 40);
    if (!sourceSha || !EVIDENCE_SHA40_PATTERN.test(sourceSha)) return null;
    output.source_sha = sourceSha.toLowerCase();
  }
  if (value.parent_sha !== undefined) {
    const parentSha = boundedEvidenceText(value.parent_sha, 40);
    if (!parentSha || !EVIDENCE_SHA40_PATTERN.test(parentSha)) return null;
    output.parent_sha = parentSha.toLowerCase();
  }
  return output;
};

type EvidenceCorrection = {
  correction_of: string;
  correction_expected_content_hash: string;
  correction_expected_version: number;
};

// Corrections propose a new reviewed record. The target identity and its
// current revision are an indivisible precondition, never a target mutation.
const parseEvidenceCorrection = (value: JsonRecord): EvidenceCorrection | null | false => {
  const keys = ["correction_of", "correction_expected_content_hash", "correction_expected_version"];
  const present = keys.filter((key) => Object.prototype.hasOwnProperty.call(value, key)).length;
  if (present === 0) return null;
  if (
    present !== keys.length ||
    typeof value.correction_of !== "string" || !EVIDENCE_UUID_PATTERN.test(value.correction_of) ||
    typeof value.correction_expected_content_hash !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.correction_expected_content_hash) ||
    typeof value.correction_expected_version !== "number" ||
    !Number.isInteger(value.correction_expected_version) ||
    value.correction_expected_version < 1 || value.correction_expected_version > 2_147_483_647
  ) return false;
  return {
    correction_of: value.correction_of.toLowerCase(),
    correction_expected_content_hash: value.correction_expected_content_hash,
    correction_expected_version: value.correction_expected_version,
  };
};

type CorrectionTargetRequest = EvidenceCorrection & { namespace: string; project_id: string };
type CorrectionTargetReader = {
  readCorrectionTarget?: (request: CorrectionTargetRequest) => Promise<{
    data: JsonRecord | null;
    error: unknown;
  }>;
};

// Exactly what is (or is about to be) persisted for one evidence candidate.
// Review-queue reconciliation is always driven from this, never from a fresh
// submission, so a healed orphan mirrors the row that actually exists.
type EvidenceSnapshot = {
  namespace: string;
  sourceRef: string;
  summary: string;
  proofStage: string;
  evidenceKind: string;
  claim: string;
  evidenceRefs: unknown;
  provenance: unknown;
  canonicalProjectId: string;
  canonicalProjectKey: string;
  idempotencyKey: string;
  fingerprint: string;
  correction: EvidenceCorrection | null;
};

// Rebuild the snapshot of an already-persisted candidate from its own stored
// columns. Returns null if the row cannot be read faithfully, so reconciliation
// fails closed rather than writing a review item that misstates the candidate.
const storedEvidenceSnapshot = (
  candidate: JsonRecord,
  namespace: string,
  sourceRef: string,
): EvidenceSnapshot | null => {
  const metadata = isRecord(candidate.metadata) ? candidate.metadata : null;
  if (!metadata) return null;
  const summary = typeof candidate.summary === "string" ? candidate.summary : null;
  const proofStage = typeof metadata.proof_stage === "string" ? metadata.proof_stage : null;
  const evidenceKind = typeof metadata.evidence_kind === "string" ? metadata.evidence_kind : null;
  const claim = typeof metadata.claim === "string" ? metadata.claim : null;
  const projectId = typeof metadata.project_id === "string" ? metadata.project_id : null;
  const projectKey = typeof metadata.project_key === "string" ? metadata.project_key : null;
  const idempotencyKey = typeof metadata.idempotency_key === "string"
    ? metadata.idempotency_key
    : null;
  const fingerprint = typeof metadata.fingerprint === "string" ? metadata.fingerprint : null;
  const correction = parseEvidenceCorrection(metadata);
  if (
    !summary || !proofStage || !evidenceKind || !EVIDENCE_KINDS.has(evidenceKind) || !claim || !projectId || !projectKey ||
    !idempotencyKey || !fingerprint || !/^[a-f0-9]{64}$/.test(fingerprint) || metadata.evidence_refs === undefined ||
    metadata.provenance === undefined || correction === false
  ) {
    return null;
  }
  return {
    namespace,
    sourceRef,
    summary,
    proofStage,
    evidenceKind,
    claim,
    evidenceRefs: metadata.evidence_refs,
    provenance: metadata.provenance,
    canonicalProjectId: projectId,
    canonicalProjectKey: projectKey,
    idempotencyKey,
    fingerprint,
    correction,
  };
};

type EnsureReviewResult =
  | { ok: true; id: string; created: boolean }
  | { ok: false; response: Response };

// Guarantee that the persisted candidate has a pending_review queue item.
// Called on every submission before any conflict decision, so a candidate left
// without a queue item by a partial failure is healed on the next request with
// the same key — including one whose content has changed.
const ensureEvidenceReviewItem = async (
  admin: AdminClient,
  principal: Principal,
  snapshot: EvidenceSnapshot,
  candidateId: string,
): Promise<EnsureReviewResult> => {
  const { data: existingReview, error: existingReviewError } = await admin
    .from("memory_review_queue_items")
    .select("id")
    .eq("user_id", principal.memory_user_id)
    .eq("namespace", snapshot.namespace)
    .eq("candidate_type", EVIDENCE_CANDIDATE_TYPE)
    .eq("source_ref", snapshot.sourceRef)
    .maybeSingle();

  if (existingReviewError) {
    console.error("pandora_evidence_review_lookup_failed", existingReviewError.message);
    return { ok: false, response: respond({ ok: false, error: "review_lookup_failed" }, 500) };
  }
  if (existingReview?.id) {
    return { ok: true, id: existingReview.id, created: false };
  }

  const { data: insertedReview, error: reviewInsertError } = await admin
    .from("memory_review_queue_items")
    .insert({
      user_id: principal.memory_user_id,
      namespace: snapshot.namespace,
      status: "pending_review",
      candidate_type: EVIDENCE_CANDIDATE_TYPE,
      normalized_text: snapshot.summary,
      evidence_snapshot: {
        hasEvidence: true,
        intakeKind: EVIDENCE_INTAKE_KIND,
        sourceRef: snapshot.sourceRef,
        proofStage: snapshot.proofStage,
        evidenceKind: snapshot.evidenceKind,
        claim: snapshot.claim,
        evidenceRefs: snapshot.evidenceRefs,
        provenance: snapshot.provenance,
        candidateId,
      },
      sensitivity_snapshot: {
        classification: "low",
        containsSecrets: false,
        containsPersonalData: false,
        containsRawArguments: false,
        containsRawResults: false,
        containsRawErrors: false,
      },
      namespace_snapshot: {
        sourceNamespace: snapshot.namespace,
        targetNamespace: snapshot.namespace,
        namespaceMatch: true,
      },
      source_metadata: {
        source: EVIDENCE_SOURCE,
        sourceKind: "pandora_evidence",
        sourceRef: snapshot.sourceRef,
        projectId: snapshot.canonicalProjectId,
        projectKey: snapshot.canonicalProjectKey,
        proofStage: snapshot.proofStage,
        evidenceKind: snapshot.evidenceKind,
        ...(snapshot.correction ?? {}),
      },
      audit_metadata: {
        schemaVersion: 1,
        candidateId,
        appendOnly: true,
        reviewRequired: true,
        idempotencyKey: snapshot.idempotencyKey,
        fingerprint: snapshot.fingerprint,
        ...(snapshot.correction ?? {}),
      },
      append_only: true,
      proposed_operation: "append",
      requires_review: true,
      source_ref: snapshot.sourceRef,
      request_hash: snapshot.fingerprint,
      fingerprint: snapshot.fingerprint,
      persistence_execution_metadata: {},
    })
    .select("id")
    .maybeSingle();

  if (reviewInsertError && errorCode(reviewInsertError) !== "23505") {
    console.error("pandora_evidence_review_insert_failed", reviewInsertError.message);
    return { ok: false, response: respond({ ok: false, error: "review_insert_failed" }, 500) };
  }
  if (insertedReview?.id) {
    return { ok: true, id: insertedReview.id, created: true };
  }

  // Lost the unique race: another concurrent submission created the queue item.
  const { data: racedReview, error: racedReviewError } = await admin
    .from("memory_review_queue_items")
    .select("id")
    .eq("user_id", principal.memory_user_id)
    .eq("namespace", snapshot.namespace)
    .eq("candidate_type", EVIDENCE_CANDIDATE_TYPE)
    .eq("source_ref", snapshot.sourceRef)
    .maybeSingle();
  if (racedReviewError || !racedReview?.id) {
    return { ok: false, response: respond({ ok: false, error: "review_recovery_failed" }, 500) };
  }
  return { ok: true, id: racedReview.id, created: false };
};

export const submitEvidenceCandidate = async (
  body: JsonRecord,
  principal: Principal,
  admin: AdminClient,
): Promise<Response> => {
  if (!principal.scopes.includes("memory:write")) {
    return respond({ ok: false, error: "scope_not_allowed" }, 403);
  }

  const allowedKeys = new Set([
    "action",
    "namespace",
    "project_id",
    "project_key",
    "title",
    "summary",
    "proof_stage",
    "evidence_kind",
    "claim",
    "evidence_refs",
    "provenance",
    "idempotency_key",
    "correction_of",
    "correction_expected_content_hash",
    "correction_expected_version",
  ]);
  if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
    return respond({ ok: false, error: "unexpected_field" }, 400);
  }
  const correction = parseEvidenceCorrection(body);
  if (correction === false) {
    return respond({ ok: false, error: "correction_precondition_invalid" }, 400);
  }
  if (correction && !principal.scopes.includes("memory:read")) {
    return respond({ ok: false, error: "scope_not_allowed" }, 403);
  }

  const namespace = boundedEvidenceText(body.namespace, 64);
  if (!namespace || !principal.allowed_namespaces.includes(namespace)) {
    return respond({ ok: false, error: "namespace_not_allowed" }, 403);
  }

  const projectId = body.project_id === null || body.project_id === undefined
    ? null
    : boundedEvidenceText(body.project_id, 64);
  const projectKey = body.project_key === null || body.project_key === undefined
    ? null
    : boundedEvidenceText(body.project_key, 96);
  if (
    (!projectId && !projectKey) ||
    (projectId && !EVIDENCE_UUID_PATTERN.test(projectId)) ||
    (projectKey && !EVIDENCE_PROJECT_KEY_PATTERN.test(projectKey))
  ) {
    return respond({ ok: false, error: "project_identity_invalid" }, 400);
  }

  const title = boundedEvidenceText(body.title, 200);
  const summary = boundedEvidenceText(body.summary, 1800);
  const proofStage = boundedEvidenceText(body.proof_stage, 64);
  const claim = boundedEvidenceText(body.claim, 1000);
  const idempotencyKey = boundedEvidenceText(body.idempotency_key, 160);
  const evidenceRefs = parseEvidenceRefs(body.evidence_refs);
  const provenance = parseEvidenceProvenance(body.provenance);
  const documentedOwnerInstruction = proofStage === "documented" &&
    provenance?.source_type === "user_instruction" &&
    evidenceRefs?.some((ref) => ref.type === "user_instruction") === true;
  // Older callers may omit the kind only when all owner-instruction evidence
  // signals agree. Explicit invalid kinds must never be silently reclassified.
  const evidenceKind = !Object.prototype.hasOwnProperty.call(body, "evidence_kind") &&
      documentedOwnerInstruction
    ? "owner_instruction"
    : boundedEvidenceText(body.evidence_kind, 64);
  if (
    !title ||
    !summary ||
    !proofStage ||
    !EVIDENCE_PROOF_STAGES.has(proofStage) ||
    !evidenceKind ||
    !EVIDENCE_KINDS.has(evidenceKind) ||
    !EVIDENCE_KIND_PROOF_STAGES[evidenceKind]?.has(proofStage) ||
    (evidenceKind === "owner_instruction" && !documentedOwnerInstruction) ||
    !claim ||
    !idempotencyKey ||
    !EVIDENCE_IDEMPOTENCY_PATTERN.test(idempotencyKey) ||
    !evidenceRefs ||
    !evidenceKindRefsValid(evidenceKind, evidenceRefs) ||
    !provenance
  ) {
    return respond({ ok: false, error: "evidence_candidate_invalid" }, 400);
  }

  const sanitized = {
    namespace,
    project_id: projectId,
    project_key: projectKey,
    title,
    summary,
    proof_stage: proofStage,
    evidence_kind: evidenceKind,
    claim,
    evidence_refs: evidenceRefs,
    provenance,
    idempotency_key: idempotencyKey,
    ...(correction ?? {}),
  };
  const sensitiveReason = evidenceSensitiveReason(sanitized);
  if (sensitiveReason) {
    return respond({
      ok: false,
      error: "sensitive_candidate_rejected",
      reason: sensitiveReason,
    }, 400);
  }

  let projectQuery = admin
    .from("pandora_projects")
    .select("id,project_key,memory_namespace,lifecycle_status")
    .eq("memory_namespace", namespace)
    .eq("lifecycle_status", "active");
  if (projectId) projectQuery = projectQuery.eq("id", projectId);
  if (projectKey) projectQuery = projectQuery.eq("project_key", projectKey);

  const { data: boundProject, error: boundProjectError } = await projectQuery.maybeSingle();
  if (boundProjectError) {
    console.error("pandora_evidence_project_lookup_failed", boundProjectError.message);
    return respond({ ok: false, error: "project_lookup_failed" }, 500);
  }
  if (
    !boundProject ||
    typeof boundProject.id !== "string" ||
    !EVIDENCE_UUID_PATTERN.test(boundProject.id) ||
    typeof boundProject.project_key !== "string" ||
    !EVIDENCE_PROJECT_KEY_PATTERN.test(boundProject.project_key)
  ) {
    return respond({ ok: false, error: "project_not_allowed" }, 403);
  }

  const canonicalProjectId = boundProject.id;
  const canonicalProjectKey = boundProject.project_key;
  const { data: projectGrant, error: projectGrantError } = await admin
    .from("pandora_project_grants")
    .select("project_id,allowed_record_types,can_read")
    .eq("principal_key", PRINCIPAL_KEY)
    .eq("project_id", canonicalProjectId)
    .eq("environment", principal.environment)
    .eq("is_active", true)
    .eq("can_propose", true)
    .is("revoked_at", null)
    .maybeSingle();
  if (projectGrantError) {
    console.error("pandora_evidence_project_grant_lookup_failed", projectGrantError.message);
    return respond({ ok: false, error: "project_grant_lookup_failed" }, 500);
  }
  if (!projectGrant?.project_id) {
    return respond({ ok: false, error: "project_not_allowed" }, 403);
  }
  if (correction && (projectGrant.can_read !== true || !Array.isArray(projectGrant.allowed_record_types))) {
    return respond({ ok: false, error: "project_not_allowed" }, 403);
  }

  const projectReference = canonicalProjectKey;
  const sourceRef = `pandora-evidence:${canonicalProjectId}:${idempotencyKey}`;
  const fingerprint = await evidenceSha256(JSON.stringify({
    namespace,
    project_id: canonicalProjectId,
    project_key: canonicalProjectKey,
    title,
    summary,
    proof_stage: proofStage,
    evidence_kind: evidenceKind,
    claim,
    evidence_refs: evidenceRefs,
    provenance,
    idempotency_key: idempotencyKey,
    ...(correction ?? {}),
  }));
  const now = new Date().toISOString();

  let candidateId: string | null = null;
  let candidateCreated = false;
  // The snapshot that is actually persisted. On a replay this is the stored
  // row, not the incoming submission, so reconciliation cannot rewrite history.
  let persistedSnapshot: EvidenceSnapshot | null = null;
  const { data: existingCandidate, error: existingCandidateError } = await admin
    .from("memory_capture_candidates")
    .select("id,summary,metadata")
    .eq("user_id", principal.memory_user_id)
    .eq("namespace", namespace)
    .eq("source", EVIDENCE_SOURCE)
    .eq("source_ref", sourceRef)
    .maybeSingle();

  if (existingCandidateError) {
    console.error("pandora_evidence_candidate_lookup_failed", existingCandidateError.message);
    return respond({ ok: false, error: "candidate_lookup_failed" }, 500);
  }

  if (existingCandidate?.id) {
    // Deliberately do NOT decide the conflict yet. The queue item is reconciled
    // first (below) so a candidate orphaned by an earlier partial failure
    // becomes visible to human review even when this retry carries new content.
    persistedSnapshot = storedEvidenceSnapshot(existingCandidate, namespace, sourceRef);
    if (!persistedSnapshot) {
      console.error("pandora_evidence_candidate_unreadable", sourceRef);
      return respond({ ok: false, error: "candidate_reconcile_failed" }, 500);
    }
    candidateId = existingCandidate.id;
  }

  if (!candidateId) {
    if (correction) {
      // Only adapters that bind this exact read to the authenticated write
      // transaction may accept corrections. Do not emulate it with an unlocked
      // broad Supabase table read on older deployments.
      const targetReader = admin as AdminClient & CorrectionTargetReader;
      if (typeof targetReader.readCorrectionTarget !== "function") {
        return respond({ ok: false, error: "correction_capture_unavailable" }, 503);
      }
      const { data: target, error: targetError } = await targetReader.readCorrectionTarget({
        ...correction,
        namespace,
        project_id: canonicalProjectId,
      });
      if (targetError) {
        return respond({ ok: false, error: "correction_target_lookup_failed" }, 503);
      }
      if (
        !target || target.id !== correction.correction_of ||
        target.user_id !== principal.memory_user_id || target.namespace !== namespace ||
        target.project_id !== canonicalProjectId || target.is_active !== true ||
        typeof target.canon_status !== "string" || !["hard_canon", "soft_canon"].includes(target.canon_status) ||
        typeof target.approved_by !== "string" || !target.approved_by.trim() ||
        typeof target.approved_at !== "string" || !Number.isFinite(Date.parse(target.approved_at)) ||
        target.revoked_at !== null || target.superseded_at !== null || target.superseded_by !== null ||
        target.content_hash !== correction.correction_expected_content_hash ||
        target.lifecycle_version !== correction.correction_expected_version ||
        typeof target.record_type !== "string" || !projectGrant.allowed_record_types.includes(target.record_type)
      ) {
        return respond({ ok: false, error: "correction_target_precondition_failed" }, 409);
      }
    }
    const candidate = {
      user_id: principal.memory_user_id,
      namespace,
      source: EVIDENCE_SOURCE,
      source_ref: sourceRef,
      raw_excerpt: null,
      redacted_excerpt: summary,
      memory_type: "business_fact",
      title,
      summary,
      importance: 8,
      sensitivity: "low",
      confidence: 0.95,
      should_capture: true,
      requires_review: true,
      status: "pending",
      reason:
        "Pandora evidence intake is review-gated. This candidate cannot become canonical without an authenticated human decision.",
      people: [],
      projects: [projectReference],
      risks: [],
      tags: ["pandora", "evidence_candidate", evidenceKind, proofStage],
      metadata: {
        schema_version: 1,
        intake_kind: EVIDENCE_INTAKE_KIND,
        project_id: canonicalProjectId,
        project_key: canonicalProjectKey,
        proof_stage: proofStage,
        evidence_kind: evidenceKind,
        claim,
        evidence_refs: evidenceRefs,
        provenance,
        idempotency_key: idempotencyKey,
        fingerprint,
        ...(correction ?? {}),
        privacy_policy: "metadata_only_v2_fail_closed",
        privacy_scan_version: EVIDENCE_PRIVACY_SCAN_VERSION,
        privacy_scan_passed: true,
        privacy_scan_scope: "canonicalized_candidate_payload",
        imported_raw_arguments: false,
        imported_raw_results: false,
        imported_raw_errors: false,
      },
      usefulness_score: 0.9,
      confidence_score: 0.95,
      freshness_score: 1,
      retrieval_weight: 0.9,
      stale_status: "active",
      scoring_version: "pandora-evidence-v1",
      scored_at: now,
    };

    const { data: insertedCandidate, error: candidateInsertError } = await admin
      .from("memory_capture_candidates")
      .insert(candidate)
      .select("id")
      .maybeSingle();

    if (candidateInsertError && errorCode(candidateInsertError) !== "23505") {
      console.error("pandora_evidence_candidate_insert_failed", candidateInsertError.message);
      return respond({ ok: false, error: "candidate_insert_failed" }, 500);
    }

    if (insertedCandidate?.id) {
      candidateCreated = true;
    }

    // INSERT returns an identity, not the persisted content. Read the exact
    // scoped row for both a fresh insert and a lost unique race. The receipt
    // must bind to storage, never to a copy of the submitted request.
    const { data: storedCandidate, error: storedCandidateError } = await admin
      .from("memory_capture_candidates")
      .select("id,summary,metadata")
      .eq("user_id", principal.memory_user_id)
      .eq("namespace", namespace)
      .eq("source", EVIDENCE_SOURCE)
      .eq("source_ref", sourceRef)
      .maybeSingle();
    if (
      storedCandidateError || !storedCandidate?.id ||
      (insertedCandidate?.id && storedCandidate.id !== insertedCandidate.id)
    ) {
      return respond({ ok: false, error: "candidate_recovery_failed" }, 500);
    }
    persistedSnapshot = storedEvidenceSnapshot(storedCandidate, namespace, sourceRef);
    if (!persistedSnapshot) {
      console.error("pandora_evidence_candidate_unreadable", sourceRef);
      return respond({ ok: false, error: "candidate_reconcile_failed" }, 500);
    }
    candidateId = storedCandidate.id;
  }

  if (!candidateId || !persistedSnapshot) {
    return respond({ ok: false, error: "candidate_recovery_failed" }, 500);
  }
  if (
    persistedSnapshot.canonicalProjectId !== canonicalProjectId ||
    persistedSnapshot.canonicalProjectKey !== canonicalProjectKey ||
    persistedSnapshot.idempotencyKey !== idempotencyKey
  ) {
    return respond({ ok: false, error: "candidate_reconcile_failed" }, 500);
  }

  // Reconcile the review queue against whatever is actually persisted. This runs
  // on every submission, so an orphaned candidate can never remain permanently
  // invisible to human review.
  const review = await ensureEvidenceReviewItem(
    admin,
    principal,
    persistedSnapshot,
    candidateId,
  );
  if (!review.ok) return review.response;
  const reviewItemId = review.id;
  const reviewCreated = review.created;

  // Only now is it safe to report a conflict: the persisted candidate is
  // queued for review, and this differing submission is rejected rather than
  // silently overwriting or dropping content.
  if (persistedSnapshot.fingerprint !== fingerprint) {
    return respond({ ok: false, error: "idempotency_conflict" }, 409);
  }
  return respond({
    ok: true,
    candidate_id: candidateId,
    review_item_id: reviewItemId,
    fingerprint: persistedSnapshot.fingerprint,
    status: "pending_review",
    idempotency_key: persistedSnapshot.idempotencyKey,
    namespace: persistedSnapshot.namespace,
    project_id: persistedSnapshot.canonicalProjectId,
    project_key: persistedSnapshot.canonicalProjectKey,
    proof_stage: persistedSnapshot.proofStage,
    evidence_kind: persistedSnapshot.evidenceKind,
    ...(persistedSnapshot.correction ?? {}),
    deduplicated: !(candidateCreated || reviewCreated),
    created_at: candidateCreated || reviewCreated ? now : null,
    canonical_memory_written: false,
    privacy_policy: "metadata_only_v1",
  }, candidateCreated || reviewCreated ? 202 : 200);
};
