import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createSearchEndpoint, searchMemory } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/handler.ts";
import { createSearchEndpoint as canonicalEndpoint } from "../supabase/functions/pandora-memory-search/handler.ts";
import { readCandidateReceiptWith, sanitizeCandidateReceiptRows } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/candidate-receipt.ts";
import { readRecordWith, sanitizeRecordRows } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/record-read.ts";

const projectId = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const projectKey = "mcpmaster-pandoras-box";
const userId = "0a436417-517f-461f-819f-08f66899cdda";
const candidateId = "65afc73e-b03a-4c2e-9f48-2bdd331429e1";
const reviewId = "11c142db-34d5-4dd0-b806-c2684503d183";
const itemId = "33e5b2de-048b-4814-b601-7d7daac7a649";
const otherId = "14d4c717-a085-498c-b7b2-f55cb50e867a";
const hash = "a".repeat(64);
const now = "2026-12-09T09:00:00.000Z";
const principal = {
  issuer: "https://oidc.vercel.com/fixture", audience: "https://vercel.com/fixture",
  subject: "owner:fixture:project:mcpmaster:environment:production",
  owner_id: "team_fixture", project_id: "prj_fixture", project_name: "mcpmaster",
  environment: "production", memory_user_id: userId, allowed_namespaces: ["real_life"],
  scopes: ["memory:read", "memory:write"], is_active: true,
};
const scope = { principal, namespace: "real_life", projectId, projectKey };
const sourceRef = `pandora-evidence:${projectId}:owner-instruction-fixture`;
const candidate = {
  id: candidateId, user_id: userId, namespace: "real_life", project_id: projectId, project_key: projectKey,
  title: "Owner instruction fixture", summary: "Use the exact project context and preserve source evidence.",
  status: "pending", requires_review: true, raw_excerpt: null, source: "pandora-post-task", source_ref: sourceRef,
  sensitivity: "low", created_at: now, proof_stage: "documented", evidence_kind: "owner_instruction",
  intake_kind: "pandora_evidence_candidate_v1", idempotency_key: "owner-instruction-fixture",
  fingerprint: hash, privacy_scan_passed: true, allowed_record_types: ["fact", "architecture"],
  review_item_id: reviewId, review_user_id: userId, review_namespace: "real_life",
  review_status: "pending_review", review_requires_review: true, review_candidate_type: "pandora_outcome",
  review_source_ref: sourceRef, review_fingerprint: hash, review_request_hash: hash, review_candidate_id: candidateId,
  review_project_id: projectId, review_project_key: projectKey, review_updated_at: now,
  review_normalized_text: "Use the exact project context and preserve source evidence.",
  review_append_only: true, review_proposed_operation: "append",
  review_persistence_status: null, review_persisted_at: null, review_persisted_memory_item_id: null,
  linked_memory_item_id: null,
};
const persisted = {
  ...candidate, review_status: "approved_for_append", review_persistence_status: "persisted",
  review_persisted_at: now, review_persisted_memory_item_id: itemId, review_persistence_project_id: projectId,
  linked_memory_item_id: itemId, linked_memory_user_id: userId, linked_memory_namespace: "real_life",
  linked_memory_project_id: projectId, linked_memory_source_ref: sourceRef,
  linked_memory_review_item_id: reviewId, linked_memory_candidate_id: candidateId,
  linked_memory_review_decision_id: otherId, linked_memory_canon_status: "hard_canon",
  linked_memory_record_type: "fact", linked_memory_is_active: true,
  linked_memory_approved_by: "owner-review-fixture", linked_memory_approved_at: now,
  linked_memory_revoked_at: null, linked_memory_superseded_at: null, linked_memory_superseded_by: null,
};
const approved = {
  id: itemId, user_id: userId, namespace: "real_life", project_id: projectId, project_key: projectKey,
  allowed_record_types: ["fact", "architecture"], can_propose: true, can_write: true, record_type: "fact", memory_type: "observation",
  title: "Approved fixture", body: "Approved source evidence.", body_byte_length: 25,
  provenance: { sourceType: "user_instruction", sourceLocator: "fixture:instruction", semanticSource: "explicit_instruction", observedAt: now },
  content_hash: hash, lifecycle_version: "1", canon_status: "hard_canon", is_active: true,
  approved_by: "owner-review-fixture", approved_at: now, created_at: now, updated_at: now,
  revoked_at: null, superseded_at: null, superseded_by: null,
};
approved.body_byte_length = Buffer.byteLength(approved.body);

function client({ candidateRows = [candidate], recordRows = [approved], grant = {}, project = {},
  candidateData, recordData, readError = null } = {}) {
  const calls = [];
  const queries = [];
  const sql = async (strings, ...values) => {
    const text = strings.join("?");
    queries.push({ text, values });
    assert.match(text.trimStart(), /^select /);
    assert.doesNotMatch(text, /\b(insert|update|delete|truncate|alter|create|drop)\s/i);
    return text.includes("from pandora_memory_native.memory_capture_candidates c") ? candidateRows : recordRows;
  };
  return {
    calls, queries,
    from(table) {
      const filters = {};
      const q = {
        select() { return q; }, eq(key, value) { filters[key] = value; return q; }, is(key, value) { filters[key] = value; return q; },
        async maybeSingle() {
          calls.push({ table, filters: structuredClone(filters) });
          if (table === "pandora_projects") return { data: { id: projectId, project_key: projectKey, memory_namespace: "real_life", lifecycle_status: "active", ...project }, error: null };
          assert.equal(table, "pandora_project_grants");
          assert.deepEqual(filters, { principal_key: "pandora-mcpmaster-production", project_id: projectId,
            environment: "production", is_active: true, can_read: true, revoked_at: null });
          return { data: { project_id: projectId, allowed_record_types: ["fact", "architecture"], can_propose: true, ...grant }, error: null };
        },
      };
      return q;
    },
    async readCandidateReceipt(input) {
      calls.push({ action: "read_candidate", input });
      if (candidateData !== undefined) return { data: candidateData, error: readError };
      try { return { data: await readCandidateReceiptWith(sql, input), error: readError }; }
      catch { return { data: null, error: { code: "CANDIDATE_READ_INVALID" } }; }
    },
    async readRecord(input) {
      calls.push({ action: "read_record", input });
      if (recordData !== undefined) return { data: recordData, error: readError };
      try { return { data: await readRecordWith(sql, input), error: readError }; }
      catch { return { data: null, error: { code: "RECORD_READ_INVALID" } }; }
    },
  };
}
const candidateRequest = (extra = {}) => ({ action: "read_candidate", namespace: "real_life", project_key: projectKey, candidate_id: candidateId, ...extra });
const recordRequest = (extra = {}) => ({ action: "read_record", namespace: "real_life", project_key: projectKey, record_id: itemId, ...extra });
async function invoke(factory, c, body, actor = principal, headers = { "x-pandora-vercel-oidc": "synthetic.fixture.identity" }) {
  const endpoint = factory({ authorize: async () => ({ ok: true, principal: actor }), client: c });
  const response = await endpoint(new Request("https://memory.invalid", { method: "POST", headers, body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
}

for (const [label, factory] of [["Tokyo", createSearchEndpoint], ["canonical", canonicalEndpoint]]) {
  test(`${label}: exact proposal receipt and replay require no query and perform only fixed reads`, async () => {
    const c = client();
    const first = await invoke(factory, c, candidateRequest({ expected_fingerprint: hash }));
    const replay = await invoke(factory, c, candidateRequest({ expected_fingerprint: hash }));
    assert.equal(first.status, 200);
    assert.deepEqual(first, replay);
    assert.equal(first.body.found, true);
    assert.equal(first.body.candidate_id, candidateId);
    assert.equal(first.body.review_item_id, reviewId);
    assert.equal(first.body.fingerprint, hash);
    assert.equal(first.body.readback_verified, true);
    assert.equal(first.body.status, "pending_review");
    assert.equal(first.body.canonical_memory_written, false);
    assert.equal(first.body.canonical_eligible, false);
    assert.equal(first.body.persisted_memory_item_id, null);
    assert.equal(c.queries.length, 2);
    assert.equal(c.calls.some(call => call.table === "memory_items"), false);
  });

  test(`${label}: exact approved read gives current hash/version and bounded provenance`, async () => {
    const c = client({ recordRows: [{ ...approved, metadata: { private: "never forwarded" }, provenance: { ...approved.provenance, rawSecret: "never forwarded" } }] });
    const result = await invoke(factory, c, recordRequest({ expected_content_hash: hash }));
    assert.equal(result.status, 200);
    assert.equal(result.body.record_id, itemId);
    assert.equal(result.body.content_hash, hash);
    assert.equal(result.body.lifecycle_version, 1);
    assert.equal(result.body.correction_ready, true);
    assert.equal(result.body.history_supported, false);
    assert.equal(result.body.successor_resolution_supported, false);
    assert.equal(result.body.retrieval_does_not_grant_authority, true);
    assert.doesNotMatch(JSON.stringify(result), /never forwarded|approved_by/);
    assert.equal(Object.hasOwn(result.body, "metadata"), false);
  });
}

test("same candidate ID with different expected fingerprint is a conflict, never replacement", async () => {
  const c = client();
  const result = await invoke(createSearchEndpoint, c, candidateRequest({ expected_fingerprint: "b".repeat(64) }));
  assert.equal(result.status, 409);
  assert.equal(result.body.error, "candidate_fingerprint_mismatch");
  assert.equal(result.body.summary, undefined);
  assert.equal(c.queries.length, 1);
  const next = await invoke(createSearchEndpoint, c, candidateRequest({ expected_fingerprint: hash }));
  assert.equal(next.body.fingerprint, hash);
});

test("expected canonical content hash detects a stale correction target", async () => {
  const result = await invoke(createSearchEndpoint, client(), recordRequest({ expected_content_hash: "b".repeat(64) }));
  assert.equal(result.status, 409);
  assert.equal(result.body.error, "record_content_hash_mismatch");
  assert.equal(result.body.body, undefined);
});

test("authorized missing IDs report no verified persistence", async () => {
  for (const request of [candidateRequest(), recordRequest()]) {
    const result = await invoke(createSearchEndpoint, client({ candidateRows: [], recordRows: [] }), request);
    assert.equal(result.status, 200);
    assert.equal(result.body.found, false);
    assert.notEqual(result.body.readback_verified, true);
    assert.equal(result.body.title, undefined);
  }
});

test("every persisted review status remains inspectable without becoming canonical", async () => {
  for (const status of ["pending_review", "needs_clarification", "blocked_namespace_mismatch", "blocked_sensitive", "blocked_policy", "approved_for_append", "rejected", "archived"]) {
    const result = await invoke(createSearchEndpoint, client({ candidateRows: [{ ...candidate, review_status: status }] }), candidateRequest());
    assert.equal(result.status, 200, status);
    assert.equal(result.body.status, status);
    assert.equal(result.body.canonical_memory_written, false);
    assert.equal(result.body.content_visible, !status.startsWith("blocked_"));
    if (status.startsWith("blocked_")) assert.equal(result.body.summary, null);
  }
});

test("privacy regression hides candidate contents while retaining a bounded status receipt", () => {
  for (const patch of [{ sensitivity: "high" }, { privacy_scan_passed: false }, { raw_excerpt: "private" }]) {
    const result = sanitizeCandidateReceiptRows([{ ...candidate, ...patch }], { ...scope, candidateId });
    assert.equal(result.content_visible, false);
    assert.equal(result.title, null);
    assert.equal(result.summary, null);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});

test("persisted lineage distinguishes current, superseded, revoked and unapproved history", () => {
  for (const [patch, state, written, eligible] of [
    [{}, "current", true, true],
    [{ review_status: "archived" }, "current", true, true],
    [{ linked_memory_superseded_at: now, linked_memory_superseded_by: otherId, linked_memory_canon_status: "retconned" }, "superseded", true, false],
    [{ linked_memory_revoked_at: now, linked_memory_is_active: false, linked_memory_canon_status: "retconned" }, "revoked", true, false],
    [{ linked_memory_approved_by: null, linked_memory_approved_at: null, linked_memory_canon_status: "draft" }, "unapproved", false, false],
    [{ allowed_record_types: ["architecture"] }, "not_retrievable", true, false],
  ]) {
    const result = sanitizeCandidateReceiptRows([{ ...persisted, ...patch }], { ...scope, candidateId });
    assert.equal(result.persistence_verified, true);
    assert.equal(result.persisted_memory_item_id, itemId);
    assert.equal(result.canonical_state, state);
    assert.equal(result.canonical_memory_written, written);
    assert.equal(result.canonical_eligible, eligible);
  }
});

test("candidate scope, fingerprint, orphan and canonical-link drift fail closed", () => {
  const badCandidates = [
    { user_id: otherId }, { namespace: "au" }, { project_id: otherId }, { project_key: "another-project" },
    { review_user_id: otherId }, { review_namespace: "au" }, { review_project_id: otherId }, { review_project_key: "another-project" },
    { review_item_id: null }, { review_candidate_id: otherId }, { review_source_ref: "another-source" },
    { review_fingerprint: "b".repeat(64) }, { review_request_hash: "b".repeat(64) }, { review_normalized_text: "changed" },
    { review_append_only: false }, { review_proposed_operation: "overwrite" }, { review_status: "invented" },
    { fingerprint: null }, { source: "untrusted-chat" }, { source_ref: "another-source" },
    { evidence_kind: "owner_instruction", proof_stage: "production_verified" },
  ];
  for (const patch of badCandidates) assert.throws(() => sanitizeCandidateReceiptRows([{ ...candidate, ...patch }], { ...scope, candidateId }), /CANDIDATE_READ_INVALID/);
  const badLinks = [
    { review_persisted_at: null }, { review_persistence_status: "failed" }, { review_persistence_project_id: otherId },
    { linked_memory_item_id: null }, { linked_memory_user_id: otherId }, { linked_memory_namespace: "au" },
    { linked_memory_project_id: otherId }, { linked_memory_review_item_id: otherId },
    { linked_memory_candidate_id: otherId }, { linked_memory_source_ref: "another-source" },
    { linked_memory_review_decision_id: null }, { review_status: "pending_review" },
  ];
  for (const patch of badLinks) assert.throws(() => sanitizeCandidateReceiptRows([{ ...persisted, ...patch }], { ...scope, candidateId }), /CANDIDATE_READ_INVALID/);
  assert.throws(() => sanitizeCandidateReceiptRows([candidate, candidate], { ...scope, candidateId }), /CANDIDATE_READ_INVALID/);
});

test("correction proposal receipts preserve and verify the exact target/hash/version tuple", async () => {
  const correction = {
    ...candidate, correction_of: itemId, correction_expected_content_hash: hash,
    correction_expected_version: "1", review_correction_of: itemId,
    review_correction_expected_content_hash: hash, review_correction_expected_version: "1",
  };
  const result = await invoke(createSearchEndpoint, client({ candidateRows: [correction] }), candidateRequest());
  assert.equal(result.status, 200);
  assert.equal(result.body.correction_of, itemId);
  assert.equal(result.body.correction_expected_content_hash, hash);
  assert.equal(result.body.correction_expected_version, 1);
  assert.equal(result.body.canonical_memory_written, false);
  for (const patch of [
    { review_correction_of: otherId }, { review_correction_expected_content_hash: "b".repeat(64) },
    { review_correction_expected_version: "2" }, { correction_expected_version: "0" },
    { correction_expected_version: "2147483648", review_correction_expected_version: "2147483648" },
    { correction_of: null }, { correction_expected_content_hash: null },
  ]) assert.throws(() => sanitizeCandidateReceiptRows([{ ...correction, ...patch }], { ...scope, candidateId }), /CANDIDATE_READ_INVALID/);
});

test("inspection projects only its fixed response contract and rejects forged adapter status", async () => {
  const receipt = sanitizeCandidateReceiptRows([candidate], { ...scope, candidateId });
  const current = sanitizeRecordRows([approved], { ...scope, recordId: itemId });
  const bounded = await invoke(createSearchEndpoint, client({ candidateData: { ...receipt, private_details: "never forward" } }), candidateRequest());
  assert.equal(bounded.status, 200);
  assert.equal(bounded.body.private_details, undefined);
  const scopedRecord = await invoke(createSearchEndpoint, client({
    recordData: { ...current, provenance: { ...current.provenance, private_details: "never forward" } },
  }), recordRequest());
  assert.equal(scopedRecord.status, 200);
  assert.equal(scopedRecord.body.provenance.private_details, undefined);
  for (const patch of [
    { project_id: otherId }, { candidate_id: otherId }, { canonical_memory_written: true },
    { canonical_eligible: true }, { status: "approved" }, { status: "blocked_sensitive", content_visible: true },
    { correction_of: itemId }, { summary: "x".repeat(1801) },
    { correction_of: itemId, correction_expected_content_hash: hash, correction_expected_version: 2147483648 },
  ]) assert.equal((await invoke(createSearchEndpoint, client({ candidateData: { ...receipt, ...patch } }), candidateRequest())).status, 503);
  for (const patch of [
    { project_id: otherId }, { record_id: otherId }, { record_type: "policy" }, { content_hash: "private details" },
    { correction_ready: true, lifecycle_version: null }, { history_supported: true },
    { lifecycle_version: 2147483648 },
    { original_body_bytes: current.original_body_bytes + 1, body_truncated: false },
  ]) assert.equal((await invoke(createSearchEndpoint, client({ recordData: { ...current, ...patch } }), recordRequest())).status, 503);
});

test("candidate inspection requires proposal privilege while approved inspection does not", async () => {
  const c = client({ grant: { can_propose: false }, recordRows: [{ ...approved, can_propose: false }] });
  assert.equal((await invoke(createSearchEndpoint, c, candidateRequest())).status, 403);
  assert.equal(c.queries.length, 0);
  const result = await invoke(createSearchEndpoint, c, recordRequest());
  assert.equal(result.status, 200);
  assert.equal(result.body.correction_ready, false);
  assert.equal(result.body.correction_unavailable_reason, "proposal_scope_not_allowed");
});

test("denied scope, namespace, project and revoked grant never reach exact ID SQL", async () => {
  for (const [options, request, actor] of [
    [{}, candidateRequest(), { ...principal, scopes: [] }],
    [{}, candidateRequest({ namespace: "au" }), principal],
    [{ project: { lifecycle_status: "archived" } }, candidateRequest(), principal],
    [{ project: { id: otherId } }, candidateRequest({ project_id: projectId }), principal],
    [{ grant: { revoked_at: now } }, candidateRequest(), principal],
    [{ grant: { can_read: false } }, recordRequest(), principal],
    [{ grant: { environment: "preview" } }, recordRequest(), principal],
  ]) {
    const c = client(options);
    assert.equal((await invoke(createSearchEndpoint, c, request, actor)).status, 403);
    assert.equal(c.queries.length, 0);
  }
});

test("malformed identities, hashes and injected fields fail before any database call", async () => {
  for (const request of [
    candidateRequest({ candidate_id: "';drop table x;--" }), candidateRequest({ expected_fingerprint: null }),
    candidateRequest({ expected_fingerprint: "x".repeat(64) }), candidateRequest({ query: "anything" }),
    candidateRequest({ sql: "select 1" }), recordRequest({ record_id: false }),
    recordRequest({ expected_content_hash: "stale" }), recordRequest({ principal_key: "other" }),
  ]) {
    const c = client();
    assert.equal((await invoke(createSearchEndpoint, c, request)).status, 400);
    assert.equal(c.calls.length, 0);
    assert.equal(c.queries.length, 0);
  }
});

test("workload authentication precedes candidate/record resolution", async () => {
  for (const request of [candidateRequest(), recordRequest()]) {
    const c = client();
    assert.equal((await invoke(createSearchEndpoint, c, request, principal, {})).status, 401);
    assert.equal(c.calls.length, 0);
  }
});

test("missing lifecycle migration remains readable but cannot seed a correction", async () => {
  for (const patch of [{ lifecycle_version: null }, { lifecycle_version: undefined }, { lifecycle_version: "0" }, { lifecycle_version: "2147483648" }, { content_hash: null }]) {
    const result = await invoke(createSearchEndpoint, client({ recordRows: [{ ...approved, ...patch }] }), recordRequest());
    assert.equal(result.status, 200);
    assert.equal(result.body.correction_ready, false);
    assert.equal(result.body.correction_metadata_ready, false);
    assert.equal(result.body.correction_unavailable_reason, "lifecycle_metadata_unavailable");
  }
});

test("record reads reject noncurrent, unapproved, out-of-type and foreign rows", () => {
  for (const patch of [
    { user_id: otherId }, { project_id: otherId }, { project_key: "other-project" }, { namespace: "au" },
    { allowed_record_types: ["policy"] }, { approved_by: null }, { approved_at: null },
    { is_active: false }, { revoked_at: now }, { superseded_at: now }, { superseded_by: otherId },
    { canon_status: "draft" },
  ]) assert.throws(() => sanitizeRecordRows([{ ...approved, ...patch }], { ...scope, recordId: itemId }), /RECORD_READ_INVALID/);
});

test("record bodies are UTF8 byte bounded with full stored hash and explicit truncation", () => {
  const body = "🚀".repeat(6000);
  const result = sanitizeRecordRows([{ ...approved, body, body_byte_length: Buffer.byteLength(body) }], { ...scope, recordId: itemId });
  assert.equal(Buffer.byteLength(result.body), 16000);
  assert.equal(result.body.includes("\uFFFD"), false);
  assert.equal(result.body_truncated, true);
  assert.equal(result.original_body_bytes, 24000);
  assert.equal(result.content_hash, hash);
  assert.equal(result.correction_ready, false);
  assert.equal(result.correction_unavailable_reason, "record_body_truncated");
});

test("native exact reads revalidate current workload identity and bind all selectors", async () => {
  for (const [read, input, rows] of [
    [readCandidateReceiptWith, { ...scope, candidateId }, [candidate]],
    [readRecordWith, { ...scope, recordId: itemId }, [approved]],
  ]) {
    let captured;
    const tx = async (strings, ...values) => { captured = { text: strings.join("?"), values }; return rows; };
    await read(tx, input);
    for (const marker of [
      "principal.is_active", "principal.memory_user_id", "principal.environment", "principal.issuer",
      "principal.audience", "principal.subject", "principal.owner_id", "principal.project_id",
      "principal.project_name", "any(principal.scopes)", "any(principal.allowed_namespaces)",
      "grant_row.can_read", "grant_row.revoked_at is null", "project.lifecycle_status = 'active'", "limit 2",
    ]) assert.ok(captured.text.includes(marker), marker);
    for (const value of [userId, projectId, projectKey, "candidateId" in input ? candidateId : input.recordId]) {
      if (value !== undefined) assert.ok(captured.values.includes(value));
    }
    assert.equal(captured.text.includes(projectId), false);
    if (read === readRecordWith) {
      assert.ok(captured.text.includes("to_jsonb(m)->>'lifecycle_version'"));
      assert.ok(captured.text.includes("m.record_type = any(grant_row.allowed_record_types)"));
    } else assert.ok(captured.text.includes("grant_row.can_read and grant_row.can_propose"));
  }
});

function searchClient({ legacy = false, logMode = "absent" } = {}) {
  const c = client({ grant: { allowed_record_types: legacy ? ["architecture"] : ["fact", "policy"] } });
  const priorFrom = c.from;
  c.logs = [];
  c.rpcCalls = [];
  c.from = table => {
    if (table !== "memory_retrieval_logs") return priorFrom(table);
    if (logMode === "absent") return {};
    const q = {
      insert(row) { c.logs.push(structuredClone(row)); return q; },
      select() { return q; },
      async maybeSingle() {
        return logMode === "fail" ? { data: null, error: { code: "UNAVAILABLE" } } :
          { data: { id: otherId }, error: null };
      },
    };
    return q;
  };
  const policy = {
    id: itemId, title: "Fixture policy", summary: "Only explicit current authorization permits actions.",
    recordType: "policy", canonStatus: "hard_canon",
    authorizationEffect: "requires_exact_runtime_scope_validity_revocation_validation",
    requiresRuntimeAuthorizationValidation: true,
  };
  const advisory = id => ({ id, title: "Fixture fact", summary: "Approved scoped fact.",
    recordType: "fact", canonStatus: "soft_canon", authorizationEffect: "none" });
  const pack = {
    schemaVersion: "2.0", status: "available", namespace: "real_life",
    project: { id: projectId, projectKey },
    authorization: { principalKey: "pandora-mcpmaster-production", environment: "production", canRead: true },
    degradation: { degraded: false, legacyUnscopedPackUsed: false }, contextSha256: hash, byteSize: 1000,
    freshness: { status: "current" }, conflicts: [], openLoops: [{ id: "loop-a" }, { id: "loop-b" }],
  };
  c.rpc = async (name, args) => {
    c.rpcCalls.push({ name, args });
    if (name === "memory_context_pack_v2") return { data: structuredClone(pack), error: null };
    if (name === "memory_pandora_search_scoped_v1") return {
      data: Array.from({ length: 60 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        title: "Legacy fixture", body: "Scoped fixture body", canon_status: "hard_canon",
      })), error: null,
    };
    assert.equal(name, "memory_task_context_v1");
    return { data: {
      schemaVersion: "m5.task-aware-retrieval.v1", status: "available", namespace: "real_life",
      project: { id: projectId, projectKey }, task: { intent: args.p_intent, actionMode: args.p_action_mode },
      authorization: { principalKey: "pandora-mcpmaster-production", environment: "production", canRead: true,
        allowedTypedClasses: ["fact", "policy"], retrievalDoesNotGrantExecutionAuthority: true },
      invariants: { advisoryMemoryNeverAuthorizes: true, policiesSeparatedFromAdvisoryMemory: true,
        policyRequiresRuntimeScopeValidityRevocationValidation: true },
      policyMemory: [policy], advisoryMemory: [advisory(candidateId), advisory(reviewId), advisory(reviewId)],
      contextSha256: hash, byteSize: 2000,
    }, error: null };
  };
  return c;
}
const searchRequest = extra => ({ namespace: "real_life", project_key: projectKey, query: "privatequerymarker deployment", ...extra });

test("max_items applies deterministically to record arrays and retains policy before advisory", async () => {
  const c = searchClient();
  const response = await searchMemory(searchRequest({ max_items: 1 }), principal, c);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.canonical_records.map(item => item.id), [itemId]);
  assert.deepEqual(result.semantic_matches.map(item => item.id), [itemId]);
  assert.equal(result.policy_memory.length, 1);
  assert.equal(result.advisory_memory.length, 0);
  assert.equal(result.open_loops.length, 1);
  assert.equal(result.retrieval_diagnostics.limits.available_record_count, 3);
  assert.equal(result.retrieval_diagnostics.limits.records_truncated, true);
  assert.equal(result.retrieval_diagnostics.limits.context_packs_independently_bounded, true);
  assert.equal(result.task_context.contextSha256, hash);
  assert.equal(result.task_context.advisoryMemory.length, 3);
  assert.equal(result.latest_context_pack.contextSha256, hash);
  assert.doesNotMatch(JSON.stringify(result.retrieval_diagnostics), /privatequerymarker/);
});

test("legacy result overflow is bounded even if an adapter ignores the SQL limit", async () => {
  const response = await searchMemory(searchRequest({ max_items: 50 }), principal, searchClient({ legacy: true }));
  const result = await response.json();
  assert.equal(result.canonical_records.length, 50);
  assert.equal(result.semantic_matches.length, 50);
  assert.equal(result.approved_record_count, 50);
  assert.equal(result.retrieval_diagnostics.algorithm, "scoped_lexical_recency");
  assert.equal(result.retrieval_diagnostics.embedding_search_used, false);
});

test("supported flags have explicit bounded effect and unsupported legacy components are diagnosed", async () => {
  const c = searchClient();
  const response = await searchMemory(searchRequest({
    include_semantic: false, include_open_loops: false, include_profiles: true, include_recent: true,
  }), principal, c);
  const result = await response.json();
  assert.equal(result.canonical_records.length, 3);
  assert.deepEqual(result.semantic_matches, []);
  assert.deepEqual(result.open_loops, []);
  assert.deepEqual(result.adaptive_profile, []);
  assert.deepEqual(result.recent_events, []);
  assert.deepEqual(result.retrieval_diagnostics.options.unsupported_requested, ["include_profiles", "include_recent"]);
  assert.equal(result.retrieval_diagnostics.options.include_semantic.applies_to, "semantic_matches_alias_only");
  assert.equal(result.retrieval_diagnostics.options.include_open_loops.applies_to, "top_level_open_loops_only");
  assert.equal(result.latest_context_pack.openLoops.length, 2);
  assert.equal(result.latest_context_pack.contextSha256, hash);
  assert.equal(c.rpcCalls.some(call => call.name === "memory_task_context_v1"), true);
});

test("invalid retrieval counts and flag types are rejected before project lookup", async () => {
  for (const extra of [
    { max_items: 0 }, { max_items: 51 }, { max_items: 1.5 }, { max_items: "1" }, { max_items: null },
    { include_semantic: "false" }, { include_profiles: null }, { include_recent: 1 }, { include_open_loops: [] },
  ]) {
    const c = searchClient();
    assert.equal((await searchMemory(searchRequest(extra), principal, c)).status, 400);
    assert.equal(c.calls.length, 0);
    assert.equal(c.rpcCalls.length, 0);
  }
});

test("retrieval logging reports actual persistence without echoing query content", async () => {
  for (const [mode, persisted, reason] of [["absent", false, "adapter_unavailable"], ["fail", false, "write_failed"], ["record", true, null]]) {
    const c = searchClient({ logMode: mode });
    const result = await (await searchMemory(searchRequest({ include_semantic: false }), principal, c)).json();
    assert.deepEqual(result.retrieval_telemetry, { persisted, reason });
    assert.equal(typeof result.retrieval_log_id === "string", persisted);
    if (c.logs.length) {
      assert.equal(c.logs[0].metadata.returned_items, 3);
      assert.equal(c.logs[0].metadata.returned_legacy_match_aliases, 0);
      assert.match(c.logs[0].query_hash, /^[a-f0-9]{64}$/);
      assert.doesNotMatch(JSON.stringify(c.logs[0]), /privatequerymarker/);
    }
  }
});

test("canonical and Tokyo inspection modules and handler are byte-identical", async () => {
  for (const name of ["handler.ts", "proposed-candidate-read.ts", "candidate-receipt.ts", "record-read.ts"]) {
    assert.equal(
      await readFile(new URL(`../ops/memory-cutover/tokyo/functions/pandora-memory-search/${name}`, import.meta.url), "utf8"),
      await readFile(new URL(`../supabase/functions/pandora-memory-search/${name}`, import.meta.url), "utf8"),
      name,
    );
  }
});
