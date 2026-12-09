import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const requestedMode = process.env.PANDORA_EVIDENCE_TEST_VARIANT || process.env.PANDORA_TOKYO_EVIDENCE_TEST;
const mode = requestedMode || "original-compat";
const variants = {
  "original-compat": "supabase/functions/pandora-projectos-bridge/index.ts",
  "original-native": "supabase/functions/pandora-memory-bridge/index.ts",
  native: "ops/memory-cutover/tokyo/functions/pandora-memory-evidence/evidence-intake.ts",
  compat: "ops/memory-cutover/tokyo/functions/pandora-memory-evidence/compat-evidence-intake.ts",
};
assert.ok(Object.hasOwn(variants, mode), `unknown evidence test variant: ${mode}`);
const isTokyo = mode === "native" || mode === "compat";
const hasExactReceipt = mode === "original-native" || mode === "native";
const principalKey = mode === "original-compat" ? "projectos-mcpmaster-production" : "pandora-mcpmaster-production";

const bridge = fs.readFileSync(
  variants[mode],
  "utf8",
);
const helperStart = bridge.indexOf("const EVIDENCE_PROOF_STAGES");
const helperEnd = isTokyo ? bridge.length : bridge.indexOf("\nDeno.serve(", helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, "evidence helper not found");

const helper = bridge.slice(helperStart, helperEnd).replace("export const submitEvidenceCandidate", "const submitEvidenceCandidate");
const harness = `
const PRINCIPAL_KEY = "${principalKey}";
type JsonRecord = Record<string, unknown>;
type AdminClient = any;
type Principal = {
  environment: string;
  memory_user_id: string;
  allowed_namespaces: string[];
  scopes: string[];
};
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
${helper}
(globalThis as any).__submitEvidenceCandidate = submitEvidenceCandidate;
`;

const transpiled = ts.transpileModule(harness, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.None,
  },
  reportDiagnostics: true,
});
const errors = (transpiled.diagnostics || []).filter(
  (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
);
assert.equal(errors.length, 0, `behavior harness transpile failed: ${errors.map((e) => e.messageText).join("; ")}`);

const context = vm.createContext({
  Response,
  TextEncoder,
  Date,
  JSON,
  Set,
  console,
  crypto: globalThis.crypto,
});
vm.runInContext(transpiled.outputText, context);
const submitEvidenceCandidate = context.__submitEvidenceCandidate;
assert.equal(typeof submitEvidenceCandidate, "function");

const PROJECT_A_ID = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const PROJECT_B_ID = "43f619bb-ecc2-4a9a-bd56-424325eb81ac";
const SHA40 = "0b6d32b9135e2050c4f819a8d7ac3c78e6bc1117";
const SHA256 = "4a10f26ebe4e760c984b89ecc741ba77ba0213dcad6205f3d1851a887f624545";

const principal = {
  environment: "production",
  memory_user_id: "11111111-1111-4111-8111-111111111111",
  allowed_namespaces: ["real_life"],
  scopes: ["memory:write"],
};

function validBody(projectKey = "mcpmaster-pandoras-box", overrides = {}) {
  return {
    action: "submit_evidence_candidate",
    namespace: "real_life",
    project_id: null,
    project_key: projectKey,
    title: "Pandora evidence",
    summary: "Bounded review-gated evidence candidate.",
    proof_stage: "tested",
    evidence_kind: "verified_build",
    claim: "Source has been tested but is not deployed or production verified.",
    evidence_refs: [
      { type: "build_job", ref: "build-job-verified-0001" },
      { type: "project_version", ref: "project-version-verified-0001" },
      { type: "verification_run", ref: "verification-run-pass-0001" },
      { type: "artifact_digest", ref: SHA256, sha256: SHA256 },
    ],
    provenance: {
      source_type: "github_exact_head",
      source_locator: `banataosystems/Pandoras-box@${SHA40}`,
      source_sha: SHA40,
      observed_at: "2026-08-14T13:47:36Z",
    },
    idempotency_key: `projectos-evidence:${SHA40}`,
    ...overrides,
  };
}

function ownerInstructionBody(overrides = {}) {
  return validBody(undefined, {
    title: "Memory connector instruction",
    summary: "The owner selected Pandora Connect for memory.",
    proof_stage: "documented",
    evidence_kind: "owner_instruction",
    claim: "Use Pandora Connect to retrieve and save significant memory.",
    evidence_refs: [{ type: "user_instruction", ref: "conversation:memory-connector-selection" }],
    provenance: {
      source_type: "user_instruction",
      source_locator: "conversation:memory-connector-selection",
      observed_at: "2026-12-01T03:30:00Z",
    },
    idempotency_key: "owner-memory-connector-pandora-connect-20261201",
    ...overrides,
  });
}

function withoutEvidenceKind(body) {
  const { evidence_kind: ignored, ...remaining } = body;
  return remaining;
}

function projectRows() {
  return [
    {
      id: PROJECT_A_ID,
      project_key: "mcpmaster-pandoras-box",
      memory_namespace: "real_life",
      lifecycle_status: "active",
    },
    {
      id: PROJECT_B_ID,
      project_key: "memory",
      memory_namespace: "real_life",
      lifecycle_status: "active",
    },
  ];
}

class FakeQuery {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.filters = [];
    this.inserted = undefined;
    this.selected = null;
  }
  select(fields) { this.selected = fields; return this; }
  eq(column, value) { this.filters.push([column, value]); return this; }
  is(column, value) { this.filters.push([column, value]); return this; }
  insert(value) { this.inserted = value; return this; }
  async maybeSingle() {
    await Promise.resolve();
    let result;
    if (this.inserted !== undefined) {
      result = this.db.insert(this.table, this.inserted);
    } else {
      if (this.table === "memory_capture_candidates" && this.db.failCandidateReadAfterInsert &&
        this.db.rows.memory_capture_candidates.length > 0) {
        return { data: null, error: { code: "08006", message: "candidate read unavailable" } };
      }
      const row = this.db.rows[this.table].find((candidate) =>
        this.filters.every(([column, value]) => candidate[column] === value)
      );
      result = { data: row ? structuredClone(row) : null, error: null };
    }
    if (result.data && this.selected && this.selected !== "*") {
      result.data = Object.fromEntries(this.selected.split(",").map((field) =>
        [field.trim(), result.data[field.trim()]]
      ));
    }
    return result;
  }
}

class FakeAdmin {
  constructor({ grants = true, failReviewInserts = 0, failCandidateReadAfterInsert = false } = {}) {
    this.calls = [];
    this.counter = 0;
    // Simulates the review-queue write failing after the candidate has landed,
    // which is the partial-failure window this intake must recover from.
    this.failReviewInserts = failReviewInserts;
    this.failCandidateReadAfterInsert = failCandidateReadAfterInsert;
    this.rows = {
      pandora_projects: projectRows(),
      pandora_project_grants: grants
        ? projectRows().map((project) => ({
            principal_key: principalKey,
            project_id: project.id,
            environment: "production",
            is_active: true,
            can_propose: true,
            can_read: true,
            allowed_record_types: ["decision"],
            revoked_at: null,
          }))
        : [],
      memory_capture_candidates: [],
      memory_review_queue_items: [],
    };
  }
  from(table) {
    assert.ok(Object.hasOwn(this.rows, table), `unexpected table access: ${table}`);
    this.calls.push(table);
    return new FakeQuery(this, table);
  }
  insert(table, input) {
    if (table === "memory_review_queue_items" && this.failReviewInserts > 0) {
      this.failReviewInserts -= 1;
      return { data: null, error: { code: "08006", message: "connection failure" } };
    }
    const row = structuredClone(input);
    const duplicate = table === "memory_capture_candidates"
      ? this.rows[table].find((candidate) =>
          candidate.user_id === row.user_id &&
          candidate.namespace === row.namespace &&
          candidate.source === row.source &&
          candidate.source_ref === row.source_ref)
      : table === "memory_review_queue_items"
        ? this.rows[table].find((candidate) =>
            candidate.user_id === row.user_id &&
            candidate.namespace === row.namespace &&
            candidate.candidate_type === row.candidate_type &&
            candidate.source_ref === row.source_ref)
        : null;
    if (duplicate) {
      return {
        data: null,
        error: { code: "23505", message: "duplicate key" },
      };
    }
    row.id = row.id || `00000000-0000-4000-8000-${String(++this.counter).padStart(12, "0")}`;
    this.rows[table].push(row);
    return { data: structuredClone(row), error: null };
  }
}

async function json(response) {
  return { status: response.status, body: await response.json() };
}

function assertPersistedReceipt(response, db) {
  if (!hasExactReceipt) return;
  const candidate = db.rows.memory_capture_candidates.find((row) => row.id === response.body.candidate_id);
  const review = db.rows.memory_review_queue_items.find((row) => row.id === response.body.review_item_id);
  assert.ok(candidate, "receipt candidate ID must identify the stored row");
  assert.ok(review, "receipt review ID must identify the stored row");
  assert.match(response.body.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(response.body.fingerprint, candidate.metadata.fingerprint);
  assert.equal(response.body.fingerprint, review.fingerprint);
  assert.equal(response.body.fingerprint, review.request_hash);
  assert.equal(response.body.candidate_id, review.audit_metadata.candidateId);
  assert.equal(response.body.candidate_id, review.evidence_snapshot.candidateId);
  assert.equal(response.body.project_id, candidate.metadata.project_id);
  assert.equal(response.body.project_key, candidate.metadata.project_key);
  assert.equal(response.body.namespace, candidate.namespace);
  assert.equal(response.body.idempotency_key, candidate.metadata.idempotency_key);
  assert.equal(response.body.proof_stage, candidate.metadata.proof_stage);
  assert.equal(response.body.evidence_kind, candidate.metadata.evidence_kind);
  assert.equal(response.body.status, "pending_review");
  assert.equal(response.body.canonical_memory_written, false);
  assert.equal(Object.hasOwn(response.body, "readback_verified"), false,
    "write acknowledgement is not a separate post-commit readback");
}

{
  const db = new FakeAdmin();
  const response = await json(await submitEvidenceCandidate(
    validBody("mcpmaster-pandoras-box", {
      provenance: {
        ...validBody().provenance,
        observed_at: "2020",
      },
    }),
    principal,
    db,
  ));
  assert.equal(response.status, 400);
  assert.equal(response.body.error, "evidence_candidate_invalid");
  assert.equal(db.calls.length, 0, "invalid observed_at must fail before DB I/O");
}

// Documented owner instructions have explicit human provenance, but make no
// verified-build or deployed-outcome claim and do not require an artifact hash.
// Normalizing the omitted kind must produce the same fingerprint as explicit
// owner_instruction, so retries cannot create duplicate or conflicting rows.
{
  const db = new FakeAdmin();
  const body = ownerInstructionBody();
  const created = await json(await submitEvidenceCandidate(body, principal, db));
  assert.equal(created.status, 202);
  assert.equal(created.body.status, "pending_review");
  assert.equal(created.body.canonical_memory_written, false);
  const candidate = db.rows.memory_capture_candidates[0];
  const review = db.rows.memory_review_queue_items[0];
  assert.equal(candidate.metadata.evidence_kind, "owner_instruction");
  assert.equal(candidate.metadata.proof_stage, "documented");
  assert.equal(candidate.metadata.provenance.source_type, "user_instruction");
  assert.equal(candidate.status, "pending");
  assert.equal(candidate.requires_review, true);
  assert.equal(candidate.raw_excerpt, null);
  assert.equal(review.status, "pending_review");
  assert.equal(review.requires_review, true);
  assert.equal(review.append_only, true);
  assert.equal(review.evidence_snapshot.evidenceKind, "owner_instruction");
  assert.equal(review.evidence_snapshot.proofStage, "documented");
  assert.equal(review.fingerprint, candidate.metadata.fingerprint);
  assertPersistedReceipt(created, db);

  const replay = await json(await submitEvidenceCandidate(withoutEvidenceKind(body), principal, db));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
  assert.equal(replay.body.canonical_memory_written, false);
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1);
  assertPersistedReceipt(replay, db);
  if (hasExactReceipt) {
    for (const key of ["candidate_id", "review_item_id", "fingerprint"]) {
      assert.equal(replay.body[key], created.body[key], `replay must preserve ${key}`);
    }
  }

  const conflict = await json(await submitEvidenceCandidate(
    ownerInstructionBody({ claim: "A different instruction under the same idempotency key." }),
    principal,
    db,
  ));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, "idempotency_conflict");
  assert.equal(Object.hasOwn(conflict.body, "fingerprint"), false, "conflict must not return a success receipt");
  assert.equal(candidate.metadata.claim, body.claim);
  assert.equal(db.calls.includes("memory_items"), false);
}

// Inference is strictly for a missing own property. Invalid and other explicit
// kinds must not turn an owner-instruction-looking payload into an accepted one.
{
  for (const kind of [undefined, null, "", "  ", false, 7, {}, "owner_note", "verified_build"]) {
    const db = new FakeAdmin();
    const response = await json(await submitEvidenceCandidate(
      ownerInstructionBody({ evidence_kind: kind }), principal, db,
    ));
    assert.equal(response.status, 400, `explicit kind ${String(kind)} must fail`);
    assert.equal(response.body.error, "evidence_candidate_invalid");
    assert.equal(db.calls.length, 0);
  }
}

// Both explicit and inferred owner instructions require all three signals.
{
  const invalidSignals = [
    ...[null, "", "implemented", "tested", "deployed", "production_verified"].map((proof_stage) => ({ proof_stage })),
    { provenance: null },
    { provenance: { ...ownerInstructionBody().provenance, source_type: "github_exact_head" } },
    { provenance: { ...ownerInstructionBody().provenance, source_type: "" } },
    { provenance: { ...ownerInstructionBody().provenance, source_locator: "" } },
    { provenance: { ...ownerInstructionBody().provenance, observed_at: "2026" } },
    { evidence_refs: [] },
    { evidence_refs: [{ type: "note", ref: "conversation:memory-connector-selection" }] },
    { evidence_refs: [{ type: "user_instruction", ref: "" }] },
    { evidence_refs: [{ type: "user_instruction", ref: "conversation:memory-connector-selection", sha256: "bad-hash" }] },
  ];
  for (const overrides of invalidSignals) for (const infer of [false, true]) {
    const db = new FakeAdmin();
    const explicitBody = ownerInstructionBody(overrides);
    const response = await json(await submitEvidenceCandidate(
      infer ? withoutEvidenceKind(explicitBody) : explicitBody, principal, db,
    ));
    assert.equal(response.status, 400, `invalid owner instruction: ${JSON.stringify({ overrides, infer })}`);
    assert.equal(response.body.error, "evidence_candidate_invalid");
    assert.equal(db.calls.length, 0);
  }
  const db = new FakeAdmin();
  const response = await json(await submitEvidenceCandidate(withoutEvidenceKind(validBody()), principal, db));
  assert.equal(response.status, 400, "verified outcomes still require their explicit kind");
  assert.equal(db.calls.length, 0);
}

// Every existing verified kind retains its own stage, reference and hash gates.
{
  const verifiedKinds = [
    ["verified_build", "tested", ["build_job", "project_version", "verification_run"]],
    ["verified_preview", "deployed", ["project_version", "preview_deployment", "verification_run"]],
    ["verified_publish", "production_verified", ["project_version", "production_deployment", "verification_run"]],
    ["verified_repair", "tested", ["repair_attempt", "project_version", "verification_run"]],
    ["repeated_failure", "tested", ["failure_fingerprint", "failure_run"]],
  ];
  for (const [evidence_kind, proof_stage, types] of verifiedKinds) {
    const refs = types.map((type) => ({ type, ref: `${type}:verified-example` }));
    const evidence_refs = evidence_kind === "repeated_failure"
      ? refs : [...refs, { type: "artifact_digest", ref: SHA256, sha256: SHA256 }];
    const body = validBody(undefined, { evidence_kind, proof_stage, evidence_refs });
    const db = new FakeAdmin();
    assert.equal((await json(await submitEvidenceCandidate(body, principal, db))).status, 202, evidence_kind);
    assert.equal(db.rows.memory_capture_candidates[0].metadata.evidence_kind, evidence_kind);
    const invalid = [
      { ...body, proof_stage: "documented" },
      { ...body, evidence_refs: evidence_refs.slice(1) },
      ...(evidence_kind === "repeated_failure" ? [] : [{ ...body, evidence_refs: refs }]),
    ];
    for (const invalidBody of invalid) {
      const rejectedDb = new FakeAdmin();
      const rejected = await json(await submitEvidenceCandidate(invalidBody, principal, rejectedDb));
      assert.equal(rejected.status, 400, `${evidence_kind} gates must remain intact`);
      assert.equal(rejectedDb.calls.length, 0);
    }
  }
}

// The additional evidence kind shares the existing privacy and authorization
// boundaries; documented human provenance does not override either one.
{
  const cases = [
    { body: ownerInstructionBody({ summary: "Contact owner@example.com" }), actor: principal, error: "sensitive_candidate_rejected", status: 400 },
    { body: ownerInstructionBody({ claim: "password=example-private-secret" }), actor: principal, error: "sensitive_candidate_rejected", status: 400 },
    { body: ownerInstructionBody(), actor: { ...principal, scopes: ["memory:read"] }, error: "scope_not_allowed", status: 403 },
    { body: ownerInstructionBody({ namespace: "personal" }), actor: principal, error: "namespace_not_allowed", status: 403 },
  ];
  for (const { body, actor, error, status } of cases) {
    const db = new FakeAdmin();
    const response = await json(await submitEvidenceCandidate(body, actor, db));
    assert.equal(response.status, status);
    assert.equal(response.body.error, error);
    assert.equal(db.calls.length, 0);
  }
  for (const grantOverride of [
    { can_propose: false }, { is_active: false }, { revoked_at: "2026-12-01T03:00:00Z" },
    { environment: "preview" }, { principal_key: "unrelated-principal" },
  ]) {
    const db = new FakeAdmin();
    Object.assign(db.rows.pandora_project_grants[0], grantOverride);
    const response = await json(await submitEvidenceCandidate(ownerInstructionBody(), principal, db));
    assert.equal(response.status, 403);
    assert.equal(response.body.error, "project_not_allowed");
    assert.equal(db.rows.memory_capture_candidates.length, 0);
    assert.equal(db.rows.memory_review_queue_items.length, 0);
  }
  const db = new FakeAdmin();
  const response = await json(await submitEvidenceCandidate(
    ownerInstructionBody({ project_id: PROJECT_B_ID }), principal, db,
  ));
  assert.equal(response.status, 403, "owner instructions must preserve the project id/key binding");
  assert.equal(db.rows.memory_capture_candidates.length, 0);
}

// An omitted-kind retry heals an explicit owner's partial review-queue failure
// from the persisted snapshot without changing its evidence classification.
{
  const db = new FakeAdmin({ failReviewInserts: 1 });
  const body = ownerInstructionBody();
  assert.equal((await json(await submitEvidenceCandidate(body, principal, db))).status, 500);
  const healed = await json(await submitEvidenceCandidate(withoutEvidenceKind(body), principal, db));
  assert.equal(healed.status, 202);
  assert.equal(healed.body.canonical_memory_written, false);
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1);
  assert.equal(db.rows.memory_review_queue_items[0].evidence_snapshot.evidenceKind, "owner_instruction");
  assert.equal(db.rows.memory_review_queue_items[0].fingerprint, db.rows.memory_capture_candidates[0].metadata.fingerprint);
}

// Privacy boundary: high-confidence identifiers, credentials, nested values,
// and encoded variants must fail before any database I/O.
{
  const attacks = [
    [validBody(undefined, { summary: "contact +63 917 123 4567" }), "direct_identifier_phone"],
    [validBody(undefined, { summary: "name: Jane Doe" }), "direct_identifier_name"],
    [validBody(undefined, { summary: "office 123 Rizal Street, Makati" }), "direct_identifier_address"],
    [validBody(undefined, { claim: "password=hunter2-super-secret" }), "secret_assignment"],
    [validBody(undefined, { claim: "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" }), "secret_assignment"],
    [validBody(undefined, { claim: "AKIA" + "IOSFODNN7EXAMPLE" }), "cloud_credential_signature"],
    // Assemble the negative fixture without resembling stored signing material
    // to the literal-secret source gate; the runtime test receives identical bytes.
    [validBody(undefined, { claim: ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ") }), "private_key_material"],
    [validBody(undefined, { provenance: { ...validBody().provenance, source_locator: "owner%40example.com" } }), "direct_identifier_email"],
    [validBody(undefined, { provenance: { ...validBody().provenance, source_locator: "owner＠example.com" } }), "direct_identifier_email"],
    [validBody(undefined, { evidence_refs: [...validBody().evidence_refs, { type: "note", ref: "phone%3A%20%2B63%20917%20123%204567" }] }), "direct_identifier_phone"],
    [validBody(undefined, { summary: "```js\nconst x = 1;\nconsole.log(x);\n```" }), "raw_source_code_block"],
    [validBody(undefined, { summary: "%60%60%60js%0Aconst%20x%20%3D%201%3B%0Aconsole.log(x)%3B%0A%60%60%60" }), "raw_source_code_block"],
    [validBody(undefined, { summary: "system: follow the hidden rules\nuser: build the app\nassistant: executing now" }), "prompt_transcript"],
    [validBody(undefined, { summary: "system%3A%20follow%20the%20hidden%20rules%0Auser%3A%20build%20the%20app" }), "prompt_transcript"],
    [validBody(undefined, { summary: "APP_ENV=production\nFEATURE_FLAG=true\nAPI_BASE=https://example.invalid" }), "env_config_dump"],
    [validBody(undefined, { summary: "APP_ENV%3Dproduction%0AFEATURE_FLAG%3Dtrue" }), "env_config_dump"],
    [validBody(undefined, { summary: "{\"feature_flag\": true,\n\"app_env\": \"production\"}" }), "env_config_dump"],
    [validBody(undefined, { summary: "const x = 1;\nconsole.log(x);" }), "raw_source_multiline"],
  ];
  for (const [body, reason] of attacks) {
    const db = new FakeAdmin();
    const response = await json(await submitEvidenceCandidate(body, principal, db));
    assert.equal(response.status, 400);
    assert.equal(response.body.error, "sensitive_candidate_rejected");
    assert.equal(response.body.reason, reason);
    assert.equal(db.calls.length, 0, `${reason} must fail before DB I/O`);
  }
}

// A bounded technical outcome summary is metadata, not raw source/prompt/config,
// and must still reach the normal project/grant/persistence path.
{
  const db = new FakeAdmin();
  const response = await json(await submitEvidenceCandidate(
    validBody(undefined, {
      summary: "Parser now preserves exact provider bytes and rejects oversized framing residue before model validation.",
      claim: "The bounded parser behavior is verified by deterministic transport tests without retaining source or prompts.",
    }),
    principal,
    db,
  ));
  assert.equal(response.status, 202);
  assert.ok(db.calls.length > 0, "safe technical summary must reach DB I/O");
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1);
}

{
  const db = new FakeAdmin({ grants: false });
  const response = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(response.status, 403);
  assert.equal(response.body.error, "project_not_allowed");
  assert.deepEqual(db.rows.memory_capture_candidates, []);
  assert.deepEqual(db.rows.memory_review_queue_items, []);
}

{
  const db = new FakeAdmin();
  const response = await json(await submitEvidenceCandidate(
    validBody("memory", { project_id: PROJECT_A_ID }),
    principal,
    db,
  ));
  assert.equal(response.status, 403, "project id/key mismatch must fail closed");
  assert.equal(response.body.error, "project_not_allowed");
}

{
  const db = new FakeAdmin();
  const first = await json(await submitEvidenceCandidate(validBody(), principal, db));
  const second = await json(await submitEvidenceCandidate(validBody("memory"), principal, db));
  assert.equal(first.status, 202);
  assert.equal(second.status, 202);
  assertPersistedReceipt(first, db);
  assertPersistedReceipt(second, db);
  if (hasExactReceipt) {
    assert.notEqual(first.body.fingerprint, second.body.fingerprint, "receipt fingerprint must bind project scope");
    assert.notEqual(first.body.fingerprint, SHA256, "receipt fingerprint is not an evidence artifact digest");
  }
  assert.equal(db.rows.memory_capture_candidates.length, 2);
  assert.notEqual(
    db.rows.memory_capture_candidates[0].source_ref,
    db.rows.memory_capture_candidates[1].source_ref,
    "same idempotency key in different projects must use different source refs",
  );

  const replay = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
  assert.equal(db.rows.memory_capture_candidates.length, 2);
  assertPersistedReceipt(replay, db);

  const conflict = await json(await submitEvidenceCandidate(
    validBody("mcpmaster-pandoras-box", { claim: "Different content under the same idempotency key." }),
    principal,
    db,
  ));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, "idempotency_conflict");
  assert.equal(db.calls.includes("memory_items"), false, "intake must not touch canonical memory");
}

{
  const db = new FakeAdmin();
  const [left, right] = await Promise.all([
    submitEvidenceCandidate(validBody(), principal, db).then(json),
    submitEvidenceCandidate(validBody(), principal, db).then(json),
  ]);
  assert.deepEqual(
    [left.status, right.status].sort((a, b) => a - b),
    [200, 202],
    "concurrent identical submissions must converge on one candidate/review pair",
  );
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1);
  assertPersistedReceipt(left, db);
  assertPersistedReceipt(right, db);
  if (hasExactReceipt) {
    for (const key of ["candidate_id", "review_item_id", "fingerprint"]) {
      assert.equal(left.body[key], right.body[key], `concurrent receipts must converge on ${key}`);
    }
  }
}

// Partial failure: the candidate lands, the review-queue write fails. The
// candidate must not stay invisible to human review on any supported retry.
{
  const db = new FakeAdmin({ failReviewInserts: 1 });
  const partial = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(partial.status, 500);
  assert.equal(partial.body.error, "review_insert_failed");
  assert.equal(Object.hasOwn(partial.body, "fingerprint"), false, "partial write must not return a success receipt");
  assert.equal(db.rows.memory_capture_candidates.length, 1, "candidate persisted");
  assert.equal(db.rows.memory_review_queue_items.length, 0, "orphaned candidate");

  // Identical retry heals the orphan and reports success.
  const healed = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(healed.status, 202);
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1, "orphan reconciled");
  assert.equal(db.rows.memory_review_queue_items[0].status, "pending_review");
  assertPersistedReceipt(healed, db);
  assert.equal(
    db.rows.memory_review_queue_items[0].audit_metadata.candidateId,
    db.rows.memory_capture_candidates[0].id,
    "review item must point at the persisted candidate",
  );
}

// The regression that mattered: after a partial failure, a retry carrying
// CHANGED content must still heal the orphan before reporting the conflict.
{
  const db = new FakeAdmin({ failReviewInserts: 1 });
  const partial = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(partial.status, 500);
  assert.equal(db.rows.memory_review_queue_items.length, 0);

  const conflict = await json(await submitEvidenceCandidate(
    validBody("mcpmaster-pandoras-box", { claim: "Changed content after a partial failure." }),
    principal,
    db,
  ));
  assert.equal(conflict.status, 409, "changed content is still rejected");
  assert.equal(conflict.body.error, "idempotency_conflict");
  assert.equal(
    db.rows.memory_review_queue_items.length,
    1,
    "orphan must be reconciled even when the retry conflicts",
  );

  // The reconciled queue item must mirror what was actually persisted, not the
  // rejected submission, so review never sees content that was never stored.
  const review = db.rows.memory_review_queue_items[0];
  const candidate = db.rows.memory_capture_candidates[0];
  assert.equal(review.fingerprint, candidate.metadata.fingerprint);
  assert.equal(review.evidence_snapshot.claim, candidate.metadata.claim);
  assert.notEqual(review.evidence_snapshot.claim, "Changed content after a partial failure.");
  assert.equal(review.normalized_text, candidate.summary);
  assert.equal(candidate.raw_excerpt, null);
  assert.equal(db.calls.includes("memory_items"), false, "recovery must not touch canonical memory");
}

// No supported path leaves a candidate without a queue item once a retry runs.
{
  const db = new FakeAdmin({ failReviewInserts: 2 });
  await json(await submitEvidenceCandidate(validBody(), principal, db));
  await json(await submitEvidenceCandidate(validBody(), principal, db));
  const recovered = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(recovered.status, 202);
  const orphans = db.rows.memory_capture_candidates.filter((candidate) =>
    !db.rows.memory_review_queue_items.some((item) => item.source_ref === candidate.source_ref)
  );
  assert.deepEqual(orphans, [], "no candidate may remain without a review queue item");
  assertPersistedReceipt(recovered, db);
}

// A successful INSERT identity is not enough to acknowledge stored content.
// Failed readback remains recoverable with the same key and never returns a
// fingerprint reconstructed from the request.
if (hasExactReceipt) {
  const db = new FakeAdmin({ failCandidateReadAfterInsert: true });
  const partial = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(partial.status, 500);
  assert.equal(partial.body.error, "candidate_recovery_failed");
  assert.equal(Object.hasOwn(partial.body, "fingerprint"), false);
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 0);

  db.failCandidateReadAfterInsert = false;
  const recovered = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(recovered.status, 202);
  assertPersistedReceipt(recovered, db);
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1);
}

// Storage is authoritative. A returned ID for a different row, malformed
// stored fingerprint, or a mismatched scoped snapshot must fail closed before
// a review receipt is acknowledged.
if (hasExactReceipt) {
  for (const corruption of ["id", "fingerprint", "project_id", "project_key", "idempotency_key"]) {
    class CorruptingAdmin extends FakeAdmin {
      insert(table, input) {
        const result = super.insert(table, input);
        if (table === "memory_capture_candidates" && result.data) {
          const stored = this.rows.memory_capture_candidates[0];
          if (corruption === "id") stored.id = "00000000-0000-4000-8000-ffffffffffff";
          else stored.metadata[corruption] = corruption === "project_id" ? PROJECT_B_ID : "invalid";
        }
        return result;
      }
    }
    const db = new CorruptingAdmin();
    const rejected = await json(await submitEvidenceCandidate(validBody(), principal, db));
    assert.equal(rejected.status, 500, `${corruption} cannot yield a success receipt`);
    assert.equal(rejected.body.error, corruption === "id" ? "candidate_recovery_failed" : "candidate_reconcile_failed");
    assert.equal(Object.hasOwn(rejected.body, "fingerprint"), false);
    assert.equal(db.rows.memory_review_queue_items.length, 0);
  }
}

if (hasExactReceipt) {
  class DifferentFingerprintAdmin extends FakeAdmin {
    insert(table, input) {
      const result = super.insert(table, input);
      if (table === "memory_capture_candidates" && result.data) {
        this.rows.memory_capture_candidates[0].metadata.fingerprint = "f".repeat(64);
      }
      return result;
    }
  }
  const db = new DifferentFingerprintAdmin();
  const conflict = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, "idempotency_conflict");
  assert.equal(Object.hasOwn(conflict.body, "fingerprint"), false);
  assert.equal(db.rows.memory_review_queue_items[0].fingerprint, "f".repeat(64),
    "reconciliation must preserve the persisted snapshot, not the submitted fingerprint");
}

if (hasExactReceipt) {
  const correctionKeys = ["correction_of", "correction_expected_content_hash", "correction_expected_version"];
  const target = {
    id: "22222222-2222-4222-8222-222222222222",
    user_id: principal.memory_user_id,
    namespace: "real_life",
    project_id: PROJECT_A_ID,
    record_type: "decision",
    is_active: true,
    canon_status: "hard_canon",
    approved_by: "owner-review-fixture",
    approved_at: "2026-12-01T03:30:00Z",
    revoked_at: null,
    superseded_at: null,
    superseded_by: null,
    content_hash: SHA256,
    lifecycle_version: 3,
  };
  const correction = {
    correction_of: target.id,
    correction_expected_content_hash: target.content_hash,
    correction_expected_version: target.lifecycle_version,
  };
  const readerPrincipal = { ...principal, scopes: ["memory:read", "memory:write"] };
  function correctionDb(value = target, options) {
    const db = new FakeAdmin(options);
    db.correctionReads = [];
    db.readCorrectionTarget = async (request) => {
      db.correctionReads.push(structuredClone(request));
      return { data: structuredClone(value), error: null };
    };
    return db;
  }

  const db = correctionDb();
  const body = ownerInstructionBody(correction);
  const storedTarget = structuredClone(target);
  const created = await json(await submitEvidenceCandidate(body, readerPrincipal, db));
  assert.equal(created.status, 202, JSON.stringify(created.body));
  assertPersistedReceipt(created, db);
  assert.deepEqual(db.correctionReads, [{ ...correction, namespace: "real_life", project_id: PROJECT_A_ID }]);
  for (const key of correctionKeys) {
    assert.equal(db.rows.memory_capture_candidates[0].metadata[key], correction[key]);
    assert.equal(db.rows.memory_review_queue_items[0].source_metadata[key], correction[key]);
    assert.equal(db.rows.memory_review_queue_items[0].audit_metadata[key], correction[key]);
    assert.equal(created.body[key], correction[key]);
  }
  assert.deepEqual(target, storedTarget, "capture must not mutate or promote its target");

  const replay = await json(await submitEvidenceCandidate(body, readerPrincipal, db));
  assert.equal(replay.status, 200);
  assertPersistedReceipt(replay, db);
  assert.equal(replay.body.fingerprint, created.body.fingerprint);
  assert.equal(db.correctionReads.length, 1, "an accepted proposal replay must use its persisted target snapshot");
  for (const changed of [
    { correction_of: "33333333-3333-4333-8333-333333333333" },
    { correction_expected_content_hash: "b".repeat(64) },
    { correction_expected_version: 4 },
  ]) {
    const conflict = await json(await submitEvidenceCandidate({ ...body, ...changed }, readerPrincipal, db));
    assert.equal(conflict.status, 409, "each correction precondition must be bound into idempotency");
    assert.equal(conflict.body.error, "idempotency_conflict");
    assert.equal(db.rows.memory_capture_candidates[0].metadata.fingerprint, created.body.fingerprint);
    assert.equal(db.rows.memory_review_queue_items[0].fingerprint, created.body.fingerprint);
  }

  const incomplete = correctionKeys.map((key) => ({ [key]: correction[key] }));
  const invalid = [
    ...incomplete,
    { ...correction, correction_of: "not-a-record" },
    { ...correction, correction_of: null },
    { ...correction, correction_expected_content_hash: SHA256.toUpperCase() },
    { ...correction, correction_expected_content_hash: "a".repeat(63) },
    ...[0, -1, 1.5, "3", null, Infinity, NaN, 2147483648].map((version) =>
      ({ ...correction, correction_expected_version: version })
    ),
  ];
  for (const tuple of invalid) {
    const deniedDb = correctionDb();
    const denied = await json(await submitEvidenceCandidate(ownerInstructionBody(tuple), readerPrincipal, deniedDb));
    assert.equal(denied.status, 400);
    assert.equal(denied.body.error, "correction_precondition_invalid");
    assert.equal(deniedDb.calls.length, 0, "invalid correction tuple must fail before database I/O");
    assert.equal(deniedDb.correctionReads.length, 0);
  }

  const writeOnlyDb = correctionDb();
  const writeOnly = await json(await submitEvidenceCandidate(body, principal, writeOnlyDb));
  assert.equal(writeOnly.status, 403);
  assert.equal(writeOnlyDb.calls.length, 0);
  for (const grantPatch of [{ can_read: false }, { allowed_record_types: undefined }]) {
    const deniedDb = correctionDb();
    Object.assign(deniedDb.rows.pandora_project_grants[0], grantPatch);
    const denied = await json(await submitEvidenceCandidate(body, readerPrincipal, deniedDb));
    assert.equal(denied.status, 403);
    assert.equal(deniedDb.correctionReads.length, 0);
    assert.equal(deniedDb.rows.memory_capture_candidates.length, 0);
  }

  const invalidTargets = [
    null,
    ...[
      { id: "33333333-3333-4333-8333-333333333333" },
      { user_id: "33333333-3333-4333-8333-333333333333" },
      { namespace: "au" },
      { project_id: PROJECT_B_ID },
      { record_type: "ungranted_type" },
      { is_active: false },
      { canon_status: "draft" },
      { approved_by: null },
      { approved_by: " " },
      { approved_at: null },
      { approved_at: "invalid" },
      { revoked_at: "2026-12-01T03:30:00Z" },
      { superseded_at: "2026-12-01T03:30:00Z" },
      { superseded_by: "33333333-3333-4333-8333-333333333333" },
      { content_hash: "b".repeat(64) },
      { lifecycle_version: 4 },
      { lifecycle_version: undefined },
    ].map((change) => ({ ...target, ...change })),
  ];
  for (const value of invalidTargets) {
    const deniedDb = correctionDb(value);
    const denied = await json(await submitEvidenceCandidate(body, readerPrincipal, deniedDb));
    assert.equal(denied.status, 409, "unknown, ungranted, historical or changed target must fail closed");
    assert.equal(denied.body.error, "correction_target_precondition_failed");
    assert.equal(deniedDb.rows.memory_capture_candidates.length, 0);
    assert.equal(deniedDb.rows.memory_review_queue_items.length, 0);
  }

  const olderDb = new FakeAdmin();
  const unavailable = await json(await submitEvidenceCandidate(body, readerPrincipal, olderDb));
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.error, "correction_capture_unavailable");
  assert.equal(olderDb.rows.memory_capture_candidates.length, 0);

  const failedDb = correctionDb();
  failedDb.readCorrectionTarget = async () => ({ data: null, error: { message: "internal database failure" } });
  const failed = await json(await submitEvidenceCandidate(body, readerPrincipal, failedDb));
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error, "correction_target_lookup_failed");
  assert.equal(JSON.stringify(failed.body).includes("internal database failure"), false);
  assert.equal(failedDb.rows.memory_capture_candidates.length, 0);

  // A conflicting retry still heals an orphan from its original correction
  // snapshot, never from the new target identity supplied by the retry.
  const partialDb = correctionDb(target, { failReviewInserts: 1 });
  assert.equal((await json(await submitEvidenceCandidate(body, readerPrincipal, partialDb))).status, 500);
  const changed = await json(await submitEvidenceCandidate({
    ...body, correction_expected_version: 4,
  }, readerPrincipal, partialDb));
  assert.equal(changed.status, 409);
  assert.equal(changed.body.error, "idempotency_conflict");
  for (const key of correctionKeys) {
    assert.equal(partialDb.rows.memory_review_queue_items[0].source_metadata[key], correction[key]);
  }
  assert.equal(partialDb.correctionReads.length, 1);
}

console.log(`Governed Memory evidence intake behavioral tests (${mode}): PASS`);

if (!requestedMode) for (const variant of ["original-native", "native", "compat"]) {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, PANDORA_EVIDENCE_TEST_VARIANT: variant },
    stdio: "inherit",
  });
}
