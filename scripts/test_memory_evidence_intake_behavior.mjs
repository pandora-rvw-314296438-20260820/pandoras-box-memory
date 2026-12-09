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

function documentedBody(sourceType = "email", overrides = {}) {
  const source = sourceType === "user_instruction"
    ? "conversation:owner-direction-0001"
    : "mail:business-reply-0001";
  return validBody(undefined, {
    title: "Documented context for review",
    summary: "Source-backed context; review is required before any canonical use.",
    claim: "The source documents a statement, without asserting build or runtime verification.",
    proof_stage: "documented",
    evidence_kind: "documented_context",
    evidence_refs: [{ type: "source_reference", ref: source }],
    provenance: {
      source_type: sourceType,
      source_locator: source,
      observed_at: "2026-12-01T03:15:00Z",
    },
    idempotency_key: `documented-context:${sourceType}:0001`,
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
  }
  select() { return this; }
  eq(column, value) { this.filters.push([column, value]); return this; }
  is(column, value) { this.filters.push([column, value]); return this; }
  insert(value) { this.inserted = value; return this; }
  async maybeSingle() {
    await Promise.resolve();
    if (this.inserted !== undefined) {
      return this.db.insert(this.table, this.inserted);
    }
    const row = this.db.rows[this.table].find((candidate) =>
      this.filters.every(([column, value]) => candidate[column] === value)
    );
    return { data: row ? structuredClone(row) : null, error: null };
  }
}

class FakeAdmin {
  constructor({ grants = true, failReviewInserts = 0 } = {}) {
    this.calls = [];
    this.counter = 0;
    // Simulates the review-queue write failing after the candidate has landed,
    // which is the partial-failure window this intake must recover from.
    this.failReviewInserts = failReviewInserts;
    this.rows = {
      pandora_projects: projectRows(),
      pandora_project_grants: grants
        ? projectRows().map((project) => ({
            principal_key: principalKey,
            project_id: project.id,
            environment: "production",
            is_active: true,
            can_propose: true,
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

  const replay = await json(await submitEvidenceCandidate(withoutEvidenceKind(body), principal, db));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
  assert.equal(replay.body.canonical_memory_written, false);
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1);

  const conflict = await json(await submitEvidenceCandidate(
    ownerInstructionBody({ claim: "A different instruction under the same idempotency key." }),
    principal,
    db,
  ));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, "idempotency_conflict");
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
}

// Partial failure: the candidate lands, the review-queue write fails. The
// candidate must not stay invisible to human review on any supported retry.
{
  const db = new FakeAdmin({ failReviewInserts: 1 });
  const partial = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(partial.status, 500);
  assert.equal(partial.body.error, "review_insert_failed");
  assert.equal(db.rows.memory_capture_candidates.length, 1, "candidate persisted");
  assert.equal(db.rows.memory_review_queue_items.length, 0, "orphaned candidate");

  // Identical retry heals the orphan and reports success.
  const healed = await json(await submitEvidenceCandidate(validBody(), principal, db));
  assert.equal(healed.status, 202);
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1, "orphan reconciled");
  assert.equal(db.rows.memory_review_queue_items[0].status, "pending_review");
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
}

// Documented business correspondence and owner directions are honest low-proof
// candidates. They require a matching source reference, not invented build hashes.
for (const sourceType of ["email", "user_instruction"]) {
  const db = new FakeAdmin();
  const body = documentedBody(sourceType);
  const accepted = await json(await submitEvidenceCandidate(body, principal, db));
  assert.equal(accepted.status, 202);
  assert.equal(accepted.body.status, "pending_review");
  assert.equal(accepted.body.canonical_memory_written, false);
  assert.equal(accepted.body.evidence_kind, "documented_context");
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1);
  const candidate = db.rows.memory_capture_candidates[0];
  const review = db.rows.memory_review_queue_items[0];
  assert.equal(candidate.metadata.proof_stage, "documented");
  assert.equal(candidate.metadata.evidence_kind, "documented_context");
  assert.equal(candidate.raw_excerpt, null);
  assert.equal(candidate.requires_review, true);
  assert.equal(review.status, "pending_review");
  assert.equal(review.evidence_snapshot.provenance.source_locator, body.evidence_refs[0].ref);
  assert.equal(review.append_only, true);
  assert.equal(db.calls.includes("memory_items"), false);

  const replay = await json(await submitEvidenceCandidate(body, principal, db));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
  const conflict = await json(await submitEvidenceCandidate(
    { ...body, claim: "Changed source interpretation under the same key." }, principal, db,
  ));
  assert.equal(conflict.status, 409);
  assert.equal(db.rows.memory_capture_candidates.length, 1);
  assert.equal(db.rows.memory_review_queue_items.length, 1);
}

// A documented label cannot upgrade evidence, omit provenance, or substitute an
// unrelated source. Existing engineering validators still require their refs/hash.
{
  const invalid = [
    ...["implemented", "tested", "deployed", "production_verified"].map((proof_stage) =>
      documentedBody("email", { proof_stage })),
    documentedBody("email", { evidence_kind: undefined }),
    withoutEvidenceKind(documentedBody("email")),
    withoutEvidenceKind(documentedBody("user_instruction")),
    documentedBody("email", { evidence_kind: "owner_approved_canon" }),
    documentedBody("email", { evidence_refs: [] }),
    documentedBody("email", { evidence_refs: [{ type: "email", ref: "mail:business-reply-0001" }] }),
    documentedBody("email", { evidence_refs: [{ type: "source_reference", ref: "mail:unrelated-0002" }] }),
    documentedBody("email", { evidence_refs: [{ type: "source_reference", ref: "" }] }),
    documentedBody("email", { provenance: undefined }),
    documentedBody("email", { provenance: { source_type: "email", source_locator: "", observed_at: "2026-12-01T03:15:00Z" } }),
    documentedBody("email", { provenance: { ...documentedBody().provenance, observed_at: "2026" } }),
    documentedBody("email", { evidence_kind: "verified_build", proof_stage: "tested" }),
    validBody(undefined, { evidence_refs: validBody().evidence_refs.slice(0, 3) }),
  ];
  for (const body of invalid) {
    const db = new FakeAdmin();
    const response = await json(await submitEvidenceCandidate(body, principal, db));
    assert.equal(response.status, 400);
    assert.equal(response.body.error, "evidence_candidate_invalid");
    assert.equal(db.calls.length, 0, "invalid evidence must fail before DB I/O");
  }
}

// The new kind does not change privacy or authorization gates.
{
  for (const [body, actor, db, error] of [
    [documentedBody("email", { summary: "Contact owner@example.com" }), principal, new FakeAdmin(), "sensitive_candidate_rejected"],
    [documentedBody("email", { claim: "password=fixture-secret-only" }), principal, new FakeAdmin(), "sensitive_candidate_rejected"],
    [documentedBody("email", { namespace: "au" }), principal, new FakeAdmin(), "namespace_not_allowed"],
    [documentedBody(), { ...principal, scopes: ["memory:read"] }, new FakeAdmin(), "scope_not_allowed"],
    [documentedBody(), principal, new FakeAdmin({ grants: false }), "project_not_allowed"],
    [documentedBody("email", { project_key: "memory", project_id: PROJECT_A_ID }), principal, new FakeAdmin(), "project_not_allowed"],
  ]) {
    const response = await json(await submitEvidenceCandidate(body, actor, db));
    assert.equal(response.body.error, error);
    assert.equal(db.rows.memory_capture_candidates.length, 0);
    assert.equal(db.rows.memory_review_queue_items.length, 0);
  }
}

console.log(`Governed Memory evidence intake behavioral tests (${mode}): PASS`);

if (!requestedMode) for (const variant of ["original-native", "native", "compat"]) {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, PANDORA_EVIDENCE_TEST_VARIANT: variant },
    stdio: "inherit",
  });
}
