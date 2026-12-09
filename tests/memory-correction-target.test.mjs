import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

// Exercise the deployed adapter itself. The transaction double captures its
// prepared SQL and returns metadata; no provider or canonical write is used.
const source = fs.readFileSync("ops/memory-cutover/tokyo/functions/pandora-memory-evidence/index.ts", "utf8");
const start = source.indexOf("const candidateCols=");
const end = source.indexOf("\nDeno.serve(");
assert.ok(start >= 0 && end > start);
const compiled = ts.transpileModule(`${source.slice(start, end)}\nglobalThis.scopedClient = scopedClient;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics.filter((item) => item.category === ts.DiagnosticCategory.Error).length, 0);
const context = vm.createContext({});
vm.runInContext(compiled.outputText, context);
const { scopedClient } = context;

const principal = {
  memory_user_id: "11111111-1111-4111-8111-111111111111",
  allowed_namespaces: ["real_life"],
  scopes: ["memory:read", "memory:write"],
  environment: "production",
};
const request = {
  namespace: "real_life",
  project_id: "7c686cbd-d968-49d5-86cc-918f5e777bd2",
  correction_of: "22222222-2222-4222-8222-222222222222",
  correction_expected_content_hash: "a".repeat(64),
  correction_expected_version: 3,
};
function fixture(rows = []) {
  const calls = [];
  const transaction = async (strings, ...values) => {
    calls.push({ statement: strings.join("?"), values });
    return structuredClone(rows);
  };
  return { calls, transaction };
}

test("correction probe binds exact identity, scope and revision and locks only the authorized rows", async () => {
  const target = { id: request.correction_of, content_hash: request.correction_expected_content_hash, lifecycle_version: 3 };
  const db = fixture([target]);
  const result = await scopedClient(db.transaction, principal, false).readCorrectionTarget(request);
  assert.deepEqual(result.data, target);
  assert.equal(result.error, null);
  assert.equal(db.calls.length, 1);
  const { statement, values } = db.calls[0];
  assert.deepEqual(values, [
    principal.environment, request.correction_of, principal.memory_user_id,
    request.namespace, request.project_id, request.correction_expected_content_hash,
    request.correction_expected_version,
  ]);
  assert.match(statement, /m\.id=\?::uuid and m\.user_id=\?::uuid/);
  assert.match(statement, /m\.namespace=\? and m\.project_id=\?::uuid/);
  assert.match(statement, /m\.content_hash=\? and m\.lifecycle_version=\?::integer/);
  assert.match(statement, /grant_row\.can_read and grant_row\.can_propose/);
  assert.match(statement, /m\.record_type=any\(grant_row\.allowed_record_types\)/);
  assert.match(statement, /project\.lifecycle_status='active'/);
  assert.match(statement, /m\.is_active and m\.canon_status in \('hard_canon','soft_canon'\)/);
  assert.match(statement, /m\.approved_by is not null/);
  assert.match(statement, /m\.approved_at is not null/);
  assert.match(statement, /m\.revoked_at is null and m\.superseded_at is null and m\.superseded_by is null/);
  assert.match(statement, /limit 2 for share of m,project,grant_row/);
  assert.doesNotMatch(statement, /\b(?:insert|update|delete|truncate)\b/i);
  assert.doesNotMatch(statement.slice(0, statement.indexOf("from pandora_memory_native.memory_items")), /\b(?:body|title|summary)\b/);
  assert.equal(statement.includes(request.correction_of), false, "target IDs must remain bound values");
});

test("correction read rejects malformed, broadened and unsupported requests before SQL", async () => {
  const missing = { ...request };
  delete missing.correction_expected_version;
  for (const value of [
    null, [], {}, missing,
    { ...request, user_id: principal.memory_user_id },
    { ...request, limit: 100 },
    { ...request, project_id: "invalid" },
    { ...request, correction_of: [request.correction_of] },
    { ...request, correction_of: "22222222-2222-4222-8222-222222222222' or true --" },
    { ...request, correction_expected_content_hash: "A".repeat(64) },
    { ...request, correction_expected_content_hash: "a".repeat(63) },
    ...[0, -1, 1.5, "3", null, Infinity, NaN, 2147483648].map((version) =>
      ({ ...request, correction_expected_version: version })
    ),
  ]) {
    const db = fixture();
    await assert.rejects(scopedClient(db.transaction, principal, false).readCorrectionTarget(value), /CORRECTION_TARGET_READ_DENIED/);
    assert.equal(db.calls.length, 0);
  }
});

test("write-only, read-only, wrong namespace and compatibility callers cannot probe canonical targets", async () => {
  for (const [actor, compat, value] of [
    [{ ...principal, scopes: ["memory:write"] }, false, request],
    [{ ...principal, scopes: ["memory:read"] }, false, request],
    [{ ...principal, scopes: undefined }, false, request],
    [principal, false, { ...request, namespace: "au" }],
    [principal, true, request],
  ]) {
    const db = fixture();
    await assert.rejects(scopedClient(db.transaction, actor, compat).readCorrectionTarget(value), /CORRECTION_TARGET_READ_DENIED/);
    assert.equal(db.calls.length, 0);
  }
});

test("missing target and duplicate rows cannot produce a fabricated target", async () => {
  const empty = fixture();
  const absent = await scopedClient(empty.transaction, principal, false).readCorrectionTarget(request);
  assert.equal(absent.data, null);
  const duplicate = fixture([{ id: request.correction_of }, { id: request.correction_of }]);
  await assert.rejects(scopedClient(duplicate.transaction, principal, false).readCorrectionTarget(request), /CORRECTION_TARGET_NON_UNIQUE/);
});

test("correction support does not open generic canonical table access", async () => {
  const db = fixture();
  await assert.rejects(
    scopedClient(db.transaction, principal, false).from("memory_items")
      .select("*").eq("user_id", principal.memory_user_id)
      .eq("namespace", request.namespace).eq("project_id", request.project_id).maybeSingle(),
    /EVIDENCE_TABLE_DENIED/,
  );
  assert.equal(db.calls.length, 0);
});
