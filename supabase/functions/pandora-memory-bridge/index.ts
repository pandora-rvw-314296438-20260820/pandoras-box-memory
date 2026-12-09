import { authorize } from "./workload-auth.ts";
import { handleOperationsMemory, readBridgeBody } from "./operations-bridge.mjs";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const PRINCIPAL_KEY = "pandora-mcpmaster-production";
const GROWTH_MEMORY_PROJECT_ID = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const GROWTH_MEMORY_PROJECT_KEY = "mcpmaster-pandoras-box";
const MAX_BODY_BYTES = 64 * 1024;
const MAX_QUERY_LENGTH = 4_000;
const MAX_ITEMS = 50;
const MAX_SEARCH_TERMS = 12;
const MIN_TERM_LENGTH = 3;
const MAX_TERM_LENGTH = 64;
const DEFAULT_CANON_STATUSES = ["hard_canon", "soft_canon"];
const RETRIEVABLE_CANON_STATUSES = new Set(["hard_canon", "soft_canon"]);
const APPROVED_CANON_STATUSES = new Set(["hard_canon", "soft_canon"]);
const STOP_TERMS = new Set([
  "and", "are", "for", "from", "has", "have", "its", "not", "our", "that",
  "the", "their", "them", "there", "these", "this", "was", "were", "what",
  "when", "which", "with", "you", "your",
]);
type JsonRecord = Record<string, unknown>;
type AdminClient = ReturnType<typeof createClient<any>>;
type Principal = {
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
type AuthorizationResult =
  | { ok: true; principal: Principal }
  | { ok: false; error: Response };

const headers = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const errorCode = (error: unknown): string =>
  typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code ?? "")
    : "";

const sha256 = async (value: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const safeSearchTerm = (query: string): string =>
  query
    .slice(0, 240)
    .replace(/[\\%_,().:'"`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const safeSearchTerms = (query: string): string[] => {
  const terms = new Set<string>();
  for (const candidate of safeSearchTerm(query).split(" ")) {
    if (candidate.length < MIN_TERM_LENGTH) continue;
    if (STOP_TERMS.has(candidate.toLowerCase())) continue;
    terms.add(candidate.slice(0, MAX_TERM_LENGTH));
    if (terms.size >= MAX_SEARCH_TERMS) break;
  }
  return [...terms];
};

const requestedCanonStatuses = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [...DEFAULT_CANON_STATUSES];
  const allowed = value.filter(
    (entry): entry is string =>
      typeof entry === "string" && RETRIEVABLE_CANON_STATUSES.has(entry),
  );
  return allowed.length ? [...new Set(allowed)] : [...DEFAULT_CANON_STATUSES];
};

const warningsFor = (input: {
  approvedCount: number;
  returnedCount: number;
  profileCount: number;
  eventCount: number;
  terms: string[];
  contextPack: unknown;
}): string[] => {
  const warnings: string[] = [];
  if (input.approvedCount === 0) {
    warnings.push(
      "No approved Memory records were returned for the Pandora service principal.",
    );
  }
  if (
    input.returnedCount === 0 &&
    input.profileCount === 0 &&
    input.eventCount === 0 &&
    input.terms.length > 0
  ) {
    warnings.push(
      "Retrieval matched no records for the supplied query terms; absence is not proof that Memory is empty.",
    );
  }
  if (input.terms.length === 0) {
    warnings.push(
      "Query contained no usable search terms; results are recency-ordered only.",
    );
  }
  if (!input.contextPack) {
    warnings.push(
      "No project-scoped context pack was returned; retrieval continued with exact-project records only.",
    );
  }
  return warnings;
};

const PROJECT_SEARCH_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const PROJECT_SEARCH_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const M5_TYPED_MEMORY_CLASSES = new Set([
  "fact",
  "pattern",
  "policy",
  "procedure",
  "failure_lesson",
  "outcome",
  "provider_performance",
]);
const M1_INTENTS = new Set([
  "communication",
  "research",
  "coding_building",
  "files",
  "device_operations",
  "business",
  "travel",
  "scheduling",
  "future_capability",
  "general_assistance",
]);
const M1_ACTION_MODES = new Set(["no_action", "read_only", "state_change"]);
const M1_CAPABILITY_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

const ingestGrowthLearning = async (
  body: JsonRecord,
  principal: Principal,
  supabase: AdminClient,
): Promise<Response> => {
  if (!principal.scopes.includes("memory:write")) {
    return respond({ ok: false, error: "scope_not_allowed" }, 403);
  }
  const payload = body.payload;
  if (!isRecord(payload) || Object.keys(body).some((key) => !["action", "payload"].includes(key))) {
    return respond({ ok: false, error: "growth_learning_payload_invalid" }, 400);
  }
  const { data, error } = await supabase.rpc("memory_ingest_growth_learning_v1", {
    p_memory_user_id: principal.memory_user_id,
    p_payload: payload,
  });
  if (error) {
    const code = errorCode(error);
    const status = code === "42501" ? 403 : code === "22023" ? 400 : code === "23505" ? 409 : 503;
    return respond({
      ok: false,
      error: status === 403 ? "growth_learning_denied"
        : status === 400 ? "growth_learning_invalid"
        : status === 409 ? "growth_learning_conflict"
        : "growth_learning_unavailable",
    }, status);
  }
  if (!isRecord(data) || data.ok !== true || data.status !== "pending_review" ||
      data.canonical_memory_written !== false || data.review_required !== true) {
    return respond({ ok: false, error: "growth_learning_receipt_invalid" }, 503);
  }
  return respond({
    ok: true,
    project: "pandora-memory-engine",
    action: "growth_learning",
    data,
  });
};

const growthApprovedContext = async (
  body: JsonRecord,
  principal: Principal,
  supabase: AdminClient,
): Promise<Response> => {
  const allowed = new Set(["action", "project_id", "project_key", "terms", "max_bytes"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return respond({ ok: false, error: "unexpected_field" }, 400);
  }
  if (!principal.scopes.includes("memory:read")) {
    return respond({ ok: false, error: "scope_not_allowed" }, 403);
  }
  if (!principal.allowed_namespaces.includes("real_life")) {
    return respond({ ok: false, error: "namespace_not_allowed" }, 403);
  }

  const projectId = typeof body.project_id === "string" ? body.project_id.trim() : "";
  const projectKey = typeof body.project_key === "string" ? body.project_key.trim() : "";
  if (projectId !== GROWTH_MEMORY_PROJECT_ID || projectKey !== GROWTH_MEMORY_PROJECT_KEY) {
    return respond({ ok: false, error: "growth_project_not_allowed" }, 403);
  }

  const rawTerms = body.terms == null ? ["facebook", "marketing", "growth"] : body.terms;
  if (!Array.isArray(rawTerms) || rawTerms.length < 1 || rawTerms.length > MAX_SEARCH_TERMS) {
    return respond({ ok: false, error: "growth_terms_invalid" }, 400);
  }
  const terms = rawTerms.map((entry) =>
    typeof entry === "string" ? entry.trim().toLowerCase() : ""
  );
  if (terms.some((term) =>
    term.length < MIN_TERM_LENGTH || term.length > MAX_TERM_LENGTH ||
    !/^[a-z0-9][a-z0-9._ -]*$/.test(term)
  )) {
    return respond({ ok: false, error: "growth_terms_invalid" }, 400);
  }
  const maxBytes = body.max_bytes == null ? 8192 : Number(body.max_bytes);
  if (!Number.isInteger(maxBytes) || maxBytes < 6144 || maxBytes > 16384) {
    return respond({ ok: false, error: "growth_max_bytes_invalid" }, 400);
  }

  const { data, error } = await supabase.rpc("memory_growth_approved_context_v1", {
    p_user_id: principal.memory_user_id,
    p_project_id: GROWTH_MEMORY_PROJECT_ID,
    p_principal_key: PRINCIPAL_KEY,
    p_terms: [...new Set(terms)],
    p_max_bytes: maxBytes,
    p_as_of: new Date().toISOString(),
  });
  if (error) {
    const code = errorCode(error);
    const status = code === "42501" ? 403 : code === "22023" ? 400 : 503;
    return respond({
      ok: false,
      error: status === 403 ? "growth_context_denied"
        : status === 400 ? "growth_context_invalid"
        : "growth_context_unavailable",
    }, status);
  }

  if (!isRecord(data)) {
    return respond({ ok: false, error: "growth_context_receipt_invalid" }, 503);
  }
  const invariants = isRecord(data.invariants) ? data.invariants : {};
  const records = Array.isArray(data.records) ? data.records : [];
  const validRecords = records.length <= 50 && records.every((value) => {
    if (!isRecord(value)) return false;
    return typeof value.memoryRecordId === "string" &&
      typeof value.memoryVersionId === "string" &&
      typeof value.reviewItemId === "string" &&
      /^[0-9a-f-]{36}$/i.test(value.memoryRecordId) &&
      /^[0-9a-f-]{36}@[0-9a-f]{64}$/i.test(value.memoryVersionId) &&
      /^[0-9a-f-]{36}$/i.test(value.reviewItemId) &&
      typeof value.recordSha256 === "string" &&
      /^[0-9a-f]{64}$/i.test(value.recordSha256) &&
      value.status === "approved_current";
  });
  const valid = data.schemaVersion === "growth.approved-memory-context.v1" &&
    data.status === "available" &&
    data.namespace === "real_life" &&
    typeof data.querySha256 === "string" && /^[0-9a-f]{64}$/i.test(data.querySha256) &&
    typeof data.contextSha256 === "string" && /^[0-9a-f]{64}$/i.test(data.contextSha256) &&
    invariants.approvedCurrentOnly === true &&
    invariants.pendingExcluded === true &&
    invariants.rejectedExcluded === true &&
    invariants.revokedExcluded === true &&
    invariants.supersededExcluded === true &&
    invariants.retrievalDoesNotGrantExecutionAuthority === true &&
    invariants.canAuthorizeSpend === false &&
    invariants.canMutateCampaigns === false &&
    invariants.canPublish === false &&
    invariants.operationsRoomRequired === false &&
    validRecords;
  if (!valid || new TextEncoder().encode(JSON.stringify(data)).byteLength > 20000) {
    return respond({ ok: false, error: "growth_context_receipt_invalid" }, 503);
  }

  return respond({
    ok: true,
    project: "pandora-memory-engine",
    action: "growth_context",
    project_id: GROWTH_MEMORY_PROJECT_ID,
    project_key: GROWTH_MEMORY_PROJECT_KEY,
    namespace: "real_life",
    data,
  });
};

const searchMemory = async (
  body: JsonRecord,
  principal: Principal,
  supabase: AdminClient,
): Promise<Response> => {
  const namespace = body.namespace;
  const query = typeof body.query === "string" ? body.query.trim() : "";
  const currentTask = typeof body.current_task === "string"
    ? body.current_task.slice(0, 2_000)
    : null;
  const intentValue = body.intent ?? body.intent_domain ?? body.intentDomain;
  const intent = typeof intentValue === "string" && intentValue.trim()
    ? intentValue.trim()
    : "general_assistance";
  const actionModeValue = body.action_mode ?? body.actionMode;
  const actionMode = typeof actionModeValue === "string" && actionModeValue.trim()
    ? actionModeValue.trim()
    : "read_only";
  const consequential = body.consequential === true;
  const capabilitiesValue = body.required_capabilities ?? body.requiredCapabilities;
  const requiredCapabilities = Array.isArray(capabilitiesValue)
    ? capabilitiesValue.filter((entry): entry is string => typeof entry === "string")
    : [];
  const requestedMax = typeof body.max_items === "number" && Number.isInteger(body.max_items)
    ? body.max_items
    : 12;
  const maxItems = Math.min(Math.max(requestedMax, 1), MAX_ITEMS);
  const projectKey = typeof body.project_key === "string" ? body.project_key.trim() : "";
  const projectIdProvided = body.project_id !== null && body.project_id !== undefined;
  const projectId = projectIdProvided && typeof body.project_id === "string"
    ? body.project_id.trim()
    : null;

  if (namespace !== "real_life" && namespace !== "au") {
    return respond({ ok: false, error: "namespace_required" }, 400);
  }
  if (!principal.allowed_namespaces.includes(namespace)) {
    return respond({ ok: false, error: "namespace_not_allowed" }, 403);
  }
  if (!principal.scopes.includes("memory:read")) {
    return respond({ ok: false, error: "scope_not_allowed" }, 403);
  }
  if (!query || query.length > MAX_QUERY_LENGTH) {
    return respond({ ok: false, error: "invalid_query" }, 400);
  }
  if (!M1_INTENTS.has(intent) || !M1_ACTION_MODES.has(actionMode)) {
    return respond({ ok: false, error: "invalid_task_context" }, 400);
  }
  if (
    requiredCapabilities.length > 16 ||
    requiredCapabilities.some((capability) =>
      capability.length > 96 || !M1_CAPABILITY_PATTERN.test(capability)
    )
  ) {
    return respond({ ok: false, error: "invalid_required_capabilities" }, 400);
  }
  if (
    !projectKey ||
    !PROJECT_SEARCH_KEY_PATTERN.test(projectKey) ||
    (projectIdProvided && (!projectId || !PROJECT_SEARCH_UUID_PATTERN.test(projectId)))
  ) {
    return respond({ ok: false, error: "project_identity_invalid" }, 400);
  }

  let projectQuery = supabase
    .from("pandora_projects")
    .select("id,project_key,memory_namespace,lifecycle_status")
    .eq("memory_namespace", namespace)
    .eq("project_key", projectKey)
    .eq("lifecycle_status", "active");
  if (projectId) projectQuery = projectQuery.eq("id", projectId);

  const { data: boundProject, error: boundProjectError } = await projectQuery.maybeSingle();
  if (boundProjectError) {
    console.error("pandora_memory_project_lookup_failed", boundProjectError.message);
    return respond({ ok: false, error: "project_lookup_failed" }, 503);
  }
  if (
    !boundProject ||
    typeof boundProject.id !== "string" ||
    !PROJECT_SEARCH_UUID_PATTERN.test(boundProject.id) ||
    typeof boundProject.project_key !== "string" ||
    !PROJECT_SEARCH_KEY_PATTERN.test(boundProject.project_key)
  ) {
    return respond({ ok: false, error: "project_not_allowed" }, 403);
  }

  const canonicalProjectId = boundProject.id;
  const canonicalProjectKey = boundProject.project_key;
  const { data: projectGrant, error: projectGrantError } = await supabase
    .from("pandora_project_grants")
    .select("project_id,allowed_record_types")
    .eq("principal_key", PRINCIPAL_KEY)
    .eq("project_id", canonicalProjectId)
    .eq("environment", principal.environment)
    .eq("is_active", true)
    .eq("can_read", true)
    .is("revoked_at", null)
    .maybeSingle();
  if (projectGrantError) {
    console.error("pandora_memory_project_grant_lookup_failed", projectGrantError.message);
    return respond({ ok: false, error: "project_grant_lookup_failed" }, 503);
  }
  if (!projectGrant?.project_id) {
    return respond({ ok: false, error: "project_not_allowed" }, 403);
  }
  const allowedRecordTypes = Array.isArray(projectGrant.allowed_record_types)
    ? projectGrant.allowed_record_types.filter(
      (entry): entry is string => typeof entry === "string" && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(entry),
    )
    : [];
  if (allowedRecordTypes.length === 0) {
    return respond({ ok: false, error: "project_grant_invalid" }, 503);
  }
  const allowedTypedClasses = allowedRecordTypes.filter((entry) => M5_TYPED_MEMORY_CLASSES.has(entry));

  const { data: contextPack, error: contextPackError } = await supabase.rpc(
    "memory_context_pack_v2",
    {
      p_project_id: canonicalProjectId,
      p_principal_key: PRINCIPAL_KEY,
      p_namespace: namespace,
      p_as_of: new Date().toISOString(),
      p_max_bytes: 12 * 1024,
    },
  );
  if (contextPackError) {
    console.error("pandora_memory_context_pack_failed", {
      code: contextPackError.code,
      message: contextPackError.message,
    });
    return respond({ ok: false, error: "context_pack_unavailable" }, 503);
  }

  const packProject = isRecord(contextPack?.project) ? contextPack.project : null;
  const packAuthorization = isRecord(contextPack?.authorization) ? contextPack.authorization : null;
  const packDegradation = isRecord(contextPack?.degradation) ? contextPack.degradation : null;
  const packFreshness = isRecord(contextPack?.freshness) ? contextPack.freshness : null;
  const packOpenLoops = Array.isArray(contextPack?.openLoops) ? contextPack.openLoops : [];
  const packConflicts = Array.isArray(contextPack?.conflicts) ? contextPack.conflicts : [];
  const contextPackValid = isRecord(contextPack) &&
    contextPack.schemaVersion === "2.0" &&
    contextPack.status === "available" &&
    contextPack.namespace === namespace &&
    packProject?.id === canonicalProjectId &&
    packProject?.projectKey === canonicalProjectKey &&
    packAuthorization?.principalKey === PRINCIPAL_KEY &&
    packAuthorization?.environment === principal.environment &&
    packAuthorization?.canRead === true &&
    packDegradation?.legacyUnscopedPackUsed === false &&
    typeof contextPack.contextSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(contextPack.contextSha256) &&
    typeof contextPack.byteSize === "number" &&
    contextPack.byteSize <= 12 * 1024;
  if (!contextPackValid) {
    return respond({ ok: false, error: "context_pack_invalid" }, 503);
  }

  const canonStatuses = requestedCanonStatuses(body.canon_statuses);
  let terms = safeSearchTerms(query);
  let retrievalMode = "project_scoped_keyword_recency_legacy_until_m5_class_grant";
  let taskContext: JsonRecord | null = null;
  let policyMemory: JsonRecord[] = [];
  let advisoryMemory: JsonRecord[] = [];
  let items: JsonRecord[] = [];

  if (allowedTypedClasses.length > 0) {
    terms = safeSearchTerms([query, currentTask ?? "", ...requiredCapabilities].join(" "));
    const { data: typedContext, error: typedContextError } = await supabase.rpc(
      "memory_task_context_v1",
      {
        p_user_id: principal.memory_user_id,
        p_namespace: namespace,
        p_project_id: canonicalProjectId,
        p_principal_key: PRINCIPAL_KEY,
        p_environment: principal.environment,
        p_intent: intent,
        p_action_mode: actionMode,
        p_consequential: consequential,
        p_terms: terms,
        p_required_capabilities: [...new Set(requiredCapabilities)],
        p_canon_statuses: canonStatuses,
        p_max_bytes: 12 * 1024,
        p_as_of: new Date().toISOString(),
      },
    );
    if (typedContextError) {
      console.error("pandora_memory_task_context_failed", {
        code: typedContextError.code,
        message: typedContextError.message,
      });
      return respond({ ok: false, error: "task_context_unavailable" }, 503);
    }
    const typedProject = isRecord(typedContext?.project) ? typedContext.project : null;
    const typedTask = isRecord(typedContext?.task) ? typedContext.task : null;
    const typedAuthorization = isRecord(typedContext?.authorization) ? typedContext.authorization : null;
    const typedInvariants = isRecord(typedContext?.invariants) ? typedContext.invariants : null;
    const typedAllowed: string[] = Array.isArray(typedAuthorization?.allowedTypedClasses)
      ? (typedAuthorization.allowedTypedClasses as unknown[]).filter((entry: unknown): entry is string => typeof entry === "string")
      : [];
    policyMemory = Array.isArray(typedContext?.policyMemory) ? typedContext.policyMemory.filter(isRecord) : [];
    advisoryMemory = Array.isArray(typedContext?.advisoryMemory) ? typedContext.advisoryMemory.filter(isRecord) : [];
    const allowedTypedSet = new Set(allowedTypedClasses);
    const typedContextValid = isRecord(typedContext) &&
      typedContext.schemaVersion === "m5.task-aware-retrieval.v1" &&
      typedContext.status === "available" &&
      typedContext.namespace === namespace &&
      typedProject?.id === canonicalProjectId &&
      typedProject?.projectKey === canonicalProjectKey &&
      typedTask?.intent === intent &&
      typedTask?.actionMode === actionMode &&
      typedAuthorization?.principalKey === PRINCIPAL_KEY &&
      typedAuthorization?.environment === principal.environment &&
      typedAuthorization?.canRead === true &&
      typedAuthorization?.retrievalDoesNotGrantExecutionAuthority === true &&
      typedAllowed.length === allowedTypedClasses.length &&
      typedAllowed.every((entry: string) => allowedTypedSet.has(entry)) &&
      typedInvariants?.advisoryMemoryNeverAuthorizes === true &&
      typedInvariants?.policiesSeparatedFromAdvisoryMemory === true &&
      typedInvariants?.policyRequiresRuntimeScopeValidityRevocationValidation === true &&
      typeof typedContext.contextSha256 === "string" &&
      /^[a-f0-9]{64}$/.test(typedContext.contextSha256) &&
      typeof typedContext.byteSize === "number" &&
      typedContext.byteSize <= 12 * 1024 &&
      advisoryMemory.every((item) => item.recordType !== "policy" && item.authorizationEffect === "none") &&
      policyMemory.every((item) => item.recordType === "policy" && item.authorizationEffect === "requires_exact_runtime_scope_validity_revocation_validation" && item.requiresRuntimeAuthorizationValidation === true);
    if (!typedContextValid) {
      return respond({ ok: false, error: "task_context_invalid" }, 503);
    }
    taskContext = typedContext as JsonRecord;
    items = [...advisoryMemory, ...policyMemory];
    retrievalMode = "m5_task_aware_bounded";
  } else {
    const { data: indexedItems, error: indexedItemsError } = await supabase.rpc(
      "memory_pandora_search_scoped_v1",
      {
        p_user_id: principal.memory_user_id,
        p_namespace: namespace,
        p_project_id: canonicalProjectId,
        p_principal_key: PRINCIPAL_KEY,
        p_environment: principal.environment,
        p_terms: terms,
        p_canon_statuses: canonStatuses,
        p_limit: maxItems,
      },
    );
    if (indexedItemsError) {
      console.error("pandora_memory_search_failed", {
        code: indexedItemsError.code,
        message: indexedItemsError.message,
      });
      return respond({ ok: false, error: "memory_query_failed" }, 503);
    }
    items = (indexedItems ?? []) as JsonRecord[];
  }

  const semanticMatches = items.map((item: JsonRecord) => ({
    id: item.id,
    source: "memory_item",
    source_ref: item.source_summary ?? item.authorityRef ?? null,
    summary: typeof item.summary === "string"
      ? item.summary
      : `${String(item.title ?? "Memory")}: ${String(item.body ?? "")}`,
    confidence: item.confidence,
    created_at: item.created_at ?? item.observedAt ?? null,
    updated_at: item.updated_at ?? item.effectiveAt ?? null,
  }));
  const canonicalRecords = items.map((item: JsonRecord) => {
    const typed = typeof item.recordType === "string";
    const canonStatus = typed ? item.canonStatus : item.canon_status;
    return {
      id: item.id,
      namespace,
      title: item.title,
      body: typed ? item.summary : item.body,
      canon_status: canonStatus,
      approved: APPROVED_CANON_STATUSES.has(String(canonStatus)),
      memory_type: typed ? item.memoryType : item.memory_type,
      strength: typed ? null : item.strength,
      confidence: item.confidence,
      source_summary: typed ? item.summary : item.source_summary,
      provenance: typed
        ? { semanticSource: item.provenanceSemanticSource ?? null }
        : isRecord(item.metadata) ? item.metadata : null,
      created_at: typed ? item.observedAt : item.created_at,
      updated_at: typed ? item.effectiveAt : item.updated_at,
      record_type: typed ? item.recordType : item.record_type,
      authority_kind: typed ? item.authorityKind : null,
      authority_ref: typed ? item.authorityRef : null,
      authorization_effect: typed ? item.authorizationEffect : "none",
    };
  });
  const approvedRecords = canonicalRecords.filter((item) => item.approved);
  const approvedCount = approvedRecords.length;
  const approvedMemoryItemIds = approvedRecords
    .map((item) => typeof item.id === "string" ? item.id : "")
    .filter((id) => EVIDENCE_UUID_PATTERN.test(id));

  const queryHash = await sha256(
    `${namespace}:${canonicalProjectId}:${query}:${intent}:${actionMode}:${consequential}:${requiredCapabilities.join(",")}`,
  );
  const { data: retrievalLog, error: logError } = await supabase
    .from("memory_retrieval_logs")
    .insert({
      user_id: principal.memory_user_id,
      namespace,
      query_hash: queryHash,
      project_id: canonicalProjectId,
      memory_item_ids: approvedMemoryItemIds,
      metadata: {
        principal: PRINCIPAL_KEY,
        source: "pandora",
        project_id: canonicalProjectId,
        project_key: canonicalProjectKey,
        intent,
        action_mode: actionMode,
        consequential,
        required_capabilities: [...new Set(requiredCapabilities)],
        retrieval_mode: retrievalMode,
        allowed_typed_classes: allowedTypedClasses,
        returned_profiles: 0,
        returned_open_loops: packOpenLoops.length,
        returned_events: 0,
        returned_items: semanticMatches.length,
        returned_approved_items: approvedCount,
        returned_policy_items: policyMemory.length,
        returned_advisory_items: advisoryMemory.length,
        returned_context_pack: true,
        context_pack_type: "MemoryContextPack v2",
        context_pack_sha256: contextPack.contextSha256,
        context_pack_degraded: packDegradation?.degraded === true,
        context_pack_has_conflicts: packConflicts.length > 0,
        returned_daily_context_pack: false,
        search_terms: terms.length,
        canon_statuses: canonStatuses,
        unscoped_components_omitted: true,
        retrieval_does_not_grant_authority: true,
      },
    })
    .select("id")
    .maybeSingle();
  if (logError) {
    console.error("pandora_memory_retrieval_log_failed", {
      code: logError.code,
      message: logError.message,
    });
  }

  const warnings = warningsFor({
    approvedCount,
    returnedCount: canonicalRecords.length,
    profileCount: 0,
    eventCount: 0,
    terms,
    contextPack,
  });
  if (allowedTypedClasses.length === 0) {
    warnings.push(
      "Project grant has no M5 typed classes; Pandora retained legacy scoped retrieval rather than silently expanding authority.",
    );
  }
  warnings.push(
    "Project isolation omits legacy unscoped profiles and events; project-scoped open loops and ContextPack v2 are returned only through the governed exact-project pack authority.",
  );

  return respond({
    ok: true,
    namespace,
    project_id: canonicalProjectId,
    project_key: canonicalProjectKey,
    retrieval_log_id: typeof retrievalLog?.id === "string" ? retrievalLog.id : null,
    approved_memory_item_ids: approvedMemoryItemIds,
    current_task: currentTask,
    intent,
    action_mode: actionMode,
    consequential,
    required_capabilities: [...new Set(requiredCapabilities)],
    allowed_typed_classes: allowedTypedClasses,
    retrieval_does_not_grant_authority: true,
    policy_memory: policyMemory,
    advisory_memory: advisoryMemory,
    task_context: taskContext,
    adaptive_profile: [],
    style_profile: [],
    project_context: [],
    people_context: [],
    risk_warnings: [],
    open_loops: packOpenLoops,
    latest_context_pack: contextPack,
    context_pack_freshness: packFreshness,
    context_pack_degraded: packDegradation?.degraded === true,
    context_pack_has_conflicts: packConflicts.length > 0,
    daily_context_pack: null,
    recent_events: [],
    semantic_matches: semanticMatches,
    canonical_records: canonicalRecords,
    approved_record_count: approvedCount,
    requested_canon_statuses: canonStatuses,
    retrieval_mode: retrievalMode,
    legacy_retrieval_mode: "project_scoped_keyword_recency",
    retrieval_reasoning_summary: retrievalMode === "m5_task_aware_bounded"
      ? "Pandora received only task-relevant, bounded, typed Memory already permitted by the exact project grant. Policy Memory is separated from advisory Memory and retrieval does not grant execution authority."
      : "Pandora retained the existing exact-project keyword/recency retrieval because this grant does not yet authorize M5 typed classes; no grant expansion was inferred.",
    warnings,
  });
};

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

const submitEvidenceCandidate = async (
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

const DECISION_TYPES = new Set(["project_spec", "build", "repair"]);
const DECISION_OUTCOMES = new Set([
  "succeeded", "failed", "accepted", "rejected", "regressed", "unknown",
]);

type DecisionScopeResult =
  | { ok: true; namespace: string; projectId: string; projectKey: string }
  | { ok: false; response: Response };

const resolveDecisionScope = async (
  body: JsonRecord,
  principal: Principal,
  admin: AdminClient,
): Promise<DecisionScopeResult> => {
  if (!principal.scopes.includes("memory:write")) {
    return { ok: false, response: respond({ ok: false, error: "scope_not_allowed" }, 403) };
  }
  const namespace = boundedEvidenceText(body.namespace, 64);
  const projectId = boundedEvidenceText(body.project_id, 64);
  const projectKey = boundedEvidenceText(body.project_key, 96);
  if (
    !namespace || !principal.allowed_namespaces.includes(namespace) ||
    !projectId || !EVIDENCE_UUID_PATTERN.test(projectId) ||
    !projectKey || !EVIDENCE_PROJECT_KEY_PATTERN.test(projectKey)
  ) {
    return { ok: false, response: respond({ ok: false, error: "project_identity_invalid" }, 400) };
  }
  const { data: project, error: projectError } = await admin
    .from("pandora_projects")
    .select("id,project_key")
    .eq("id", projectId)
    .eq("project_key", projectKey)
    .eq("memory_namespace", namespace)
    .eq("lifecycle_status", "active")
    .maybeSingle();
  if (projectError) {
    return { ok: false, response: respond({ ok: false, error: "project_lookup_failed" }, 503) };
  }
  if (!project?.id || project.id !== projectId || project.project_key !== projectKey) {
    return { ok: false, response: respond({ ok: false, error: "project_not_allowed" }, 403) };
  }
  const { data: grant, error: grantError } = await admin
    .from("pandora_project_grants")
    .select("project_id,allowed_record_types")
    .eq("principal_key", PRINCIPAL_KEY)
    .eq("project_id", projectId)
    .eq("environment", principal.environment)
    .eq("is_active", true)
    .eq("can_read", true)
    .is("revoked_at", null)
    .maybeSingle();
  if (grantError) {
    return { ok: false, response: respond({ ok: false, error: "project_grant_lookup_failed" }, 503) };
  }
  if (!grant?.project_id) {
    return { ok: false, response: respond({ ok: false, error: "project_not_allowed" }, 403) };
  }
  return { ok: true, namespace, projectId, projectKey };
};

const recordDecisionInfluence = async (
  body: JsonRecord,
  principal: Principal,
  admin: AdminClient,
): Promise<Response> => {
  const allowed = new Set([
    "action", "namespace", "project_id", "project_key", "retrieval_log_id",
    "decision_type", "decision_id", "decision_run_id",
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return respond({ ok: false, error: "unexpected_field" }, 400);
  }
  const scope = await resolveDecisionScope(body, principal, admin);
  if (!scope.ok) return scope.response;
  const retrievalLogId = boundedEvidenceText(body.retrieval_log_id, 64);
  const decisionType = boundedEvidenceText(body.decision_type, 32);
  const decisionId = boundedEvidenceText(body.decision_id, 64);
  const decisionRunId = body.decision_run_id == null
    ? null
    : boundedEvidenceText(body.decision_run_id, 64);
  if (
    !retrievalLogId || !EVIDENCE_UUID_PATTERN.test(retrievalLogId) ||
    !decisionType || !DECISION_TYPES.has(decisionType) ||
    !decisionId || !EVIDENCE_UUID_PATTERN.test(decisionId) ||
    (decisionRunId !== null && !EVIDENCE_UUID_PATTERN.test(decisionRunId))
  ) {
    return respond({ ok: false, error: "decision_lineage_invalid" }, 400);
  }
  const { data, error } = await admin.rpc("memory_bind_decision_context_v1", {
    p_memory_user_id: principal.memory_user_id,
    p_namespace: scope.namespace,
    p_project_id: scope.projectId,
    p_retrieval_log_id: retrievalLogId,
    p_decision_type: decisionType,
    p_decision_id: decisionId,
    p_decision_run_id: decisionRunId,
  });
  if (error) {
    const code = errorCode(error);
    return respond(
      { ok: false, error: code === "23505" ? "decision_lineage_conflict" : code === "P0002" ? "retrieval_not_found" : "decision_lineage_failed" },
      code === "23505" ? 409 : code === "P0002" ? 404 : 503,
    );
  }
  return respond({
    ok: true,
    namespace: scope.namespace,
    project_id: scope.projectId,
    project_key: scope.projectKey,
    lineage: data,
  });
};

const recordDecisionOutcome = async (
  body: JsonRecord,
  principal: Principal,
  admin: AdminClient,
): Promise<Response> => {
  const allowed = new Set([
    "action", "namespace", "project_id", "project_key", "retrieval_log_id",
    "decision_type", "decision_id", "outcome_run_id", "outcome_status",
    "usefulness_delta", "evidence_ref",
  ]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return respond({ ok: false, error: "unexpected_field" }, 400);
  }
  const scope = await resolveDecisionScope(body, principal, admin);
  if (!scope.ok) return scope.response;
  const retrievalLogId = boundedEvidenceText(body.retrieval_log_id, 64);
  const decisionType = boundedEvidenceText(body.decision_type, 32);
  const decisionId = boundedEvidenceText(body.decision_id, 64);
  const outcomeRunId = boundedEvidenceText(body.outcome_run_id, 64);
  const outcomeStatus = boundedEvidenceText(body.outcome_status, 32);
  const evidenceRef = boundedEvidenceText(body.evidence_ref, 500);
  const usefulnessDelta = typeof body.usefulness_delta === "number"
    ? body.usefulness_delta
    : Number.NaN;
  if (
    !retrievalLogId || !EVIDENCE_UUID_PATTERN.test(retrievalLogId) ||
    !decisionType || !DECISION_TYPES.has(decisionType) ||
    !decisionId || !EVIDENCE_UUID_PATTERN.test(decisionId) ||
    !outcomeRunId || !EVIDENCE_UUID_PATTERN.test(outcomeRunId) ||
    !outcomeStatus || !DECISION_OUTCOMES.has(outcomeStatus) ||
    !Number.isFinite(usefulnessDelta) || usefulnessDelta < -1 || usefulnessDelta > 1 ||
    !evidenceRef || evidenceSensitiveReason({ evidence_ref: evidenceRef })
  ) {
    return respond({ ok: false, error: "decision_outcome_invalid" }, 400);
  }
  const { data, error } = await admin.rpc("memory_record_decision_outcome_v1", {
    p_memory_user_id: principal.memory_user_id,
    p_namespace: scope.namespace,
    p_project_id: scope.projectId,
    p_retrieval_log_id: retrievalLogId,
    p_decision_type: decisionType,
    p_decision_id: decisionId,
    p_outcome_run_id: outcomeRunId,
    p_outcome_status: outcomeStatus,
    p_usefulness_delta: usefulnessDelta,
    p_evidence_ref: evidenceRef,
  });
  if (error) {
    const code = errorCode(error);
    return respond(
      { ok: false, error: code === "23505" ? "outcome_lineage_conflict" : code === "P0002" ? "decision_lineage_not_found" : "decision_outcome_failed" },
      code === "23505" ? 409 : code === "P0002" ? 404 : 503,
    );
  }
  return respond({
    ok: true,
    namespace: scope.namespace,
    project_id: scope.projectId,
    project_key: scope.projectKey,
    outcome: data,
    canonical_memory_written: false,
  });
};

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") {
    return respond({ ok: false, error: "method_not_allowed" }, 405);
  }
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return respond({ ok: false, error: "payload_too_large" }, 413);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return respond({ ok: false, error: "bridge_runtime_unavailable" }, 503);
  }

  const supabase: AdminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const authorization = await authorize(request, supabase);
  if (!authorization.ok) return authorization.error;

  const body = await readBridgeBody(request).catch(() => null) as JsonRecord | null;
  if (!body) return respond({ ok: false, error: "invalid_json" }, 400);

  if (body.action === "operations") {
    const result = await handleOperationsMemory(body, authorization.principal, supabase, { signal: request.signal });
    return respond(result.body, result.status);
  }
  if (body.action === "growth_learning") {
    return ingestGrowthLearning(body, authorization.principal, supabase);
  }
  if (body.action === "growth_context") {
    return growthApprovedContext(body, authorization.principal, supabase);
  }
  if (body.action === "health") {
    if (!authorization.principal.scopes.includes("memory:health")) {
      return respond({ ok: false, error: "scope_not_allowed" }, 403);
    }
    return respond({
      ok: true,
      project: "pandora-memory-engine",
      status: "pandora-connected",
      context_pack_hydration: "active",
      daily_context_pack: "scheduled_15m",
      post_task_learning: "review_gated",
    });
  }
  if (body.action === "submit_evidence_candidate") {
    return submitEvidenceCandidate(body, authorization.principal, supabase);
  }
  if (body.action === "record_decision_influence") {
    return recordDecisionInfluence(body, authorization.principal, supabase);
  }
  if (body.action === "record_decision_outcome") {
    return recordDecisionOutcome(body, authorization.principal, supabase);
  }
  if (body.action === "search") {
    return searchMemory(body, authorization.principal, supabase);
  }
  return respond({ ok: false, error: "unsupported_action" }, 400);
});
