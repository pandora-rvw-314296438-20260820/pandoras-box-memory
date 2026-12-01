import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import ts from "typescript";

// Install postgres@3.4.7 into a temporary prefix and point this variable at its
// package directory. The regression uses the production driver's real wire
// serializer without a production connection or a repository dependency change.
const driverRoot = process.env.PANDORA_POSTGRES_TEST_DIR;
assert.ok(driverRoot, "Set PANDORA_POSTGRES_TEST_DIR to the temporary postgres@3.4.7 package directory");
const driverPackage = JSON.parse(fs.readFileSync(path.join(driverRoot, "package.json"), "utf8"));
assert.equal(driverPackage.version, "3.4.7", "Exercise the exact deployed driver version");
const { default: postgres } = await import(pathToFileURL(path.join(driverRoot, "src/index.js")).href);

const source = fs.readFileSync("ops/memory-cutover/tokyo/functions/pandora-memory-evidence/index.ts", "utf8");
const adapter = source.slice(source.indexOf("const candidateCols="), source.indexOf("\nDeno.serve("));
assert.ok(adapter.includes("function scopedClient"));
const compiled = ts.transpileModule(`${adapter}\nglobalThis.adapter = { scopedClient, candidateCols, reviewCols };`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics.filter(item => item.category === ts.DiagnosticCategory.Error).length, 0);
const context = vm.createContext({});
vm.runInContext(compiled.outputText, context);
const { scopedClient, candidateCols, reviewCols } = context.adapter;

const i16 = value => { const bytes = Buffer.alloc(2); bytes.writeInt16BE(value); return bytes; };
const i32 = value => { const bytes = Buffer.alloc(4); bytes.writeInt32BE(value); return bytes; };
const cstring = value => Buffer.from(`${value}\0`);
const message = (tag, payload = Buffer.alloc(0)) => Buffer.concat([Buffer.from(tag), i32(payload.length + 4), payload]);
const returnedId = "00000000-0000-4000-8000-000000000001";
const captures = [];
const sockets = new Set();

// A minimal local PostgreSQL protocol peer describes $1 as JSONB (OID 3802),
// exactly as $1::jsonb does in production. The actual pinned driver then emits
// its Bind message. Only that emitted parameter is inspected; no substitute
// serializer is used by this test.
const server = net.createServer(socket => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  let buffered = Buffer.alloc(0);
  let startup = true;
  let statement = "";
  let bound;
  socket.on("data", chunk => {
    buffered = Buffer.concat([buffered, chunk]);
    while (true) {
      if (startup) {
        if (buffered.length < 4 || buffered.length < buffered.readInt32BE(0)) return;
        buffered = buffered.subarray(buffered.readInt32BE(0));
        startup = false;
        socket.write(Buffer.concat([
          message("R", i32(0)),
          message("S", Buffer.concat([cstring("client_encoding"), cstring("UTF8")])),
          message("S", Buffer.concat([cstring("server_version"), cstring("17.0")])),
          message("K", Buffer.concat([i32(1), i32(1)])),
          message("Z", Buffer.from("I")),
        ]));
        continue;
      }
      if (buffered.length < 5) return;
      const length = buffered.readInt32BE(1);
      if (buffered.length < length + 1) return;
      const tag = String.fromCharCode(buffered[0]);
      const body = buffered.subarray(5, length + 1);
      buffered = buffered.subarray(length + 1);
      if (tag === "P") {
        const nameEnd = body.indexOf(0);
        statement = body.subarray(nameEnd + 1, body.indexOf(0, nameEnd + 1)).toString();
        socket.write(message("1"));
      } else if (tag === "D") {
        socket.write(Buffer.concat([
          message("t", Buffer.concat([i16(1), i32(3802)])),
          message("T", Buffer.concat([
            i16(1), cstring("id"), i32(0), i16(0), i32(25), i16(-1), i32(-1), i16(0),
          ])),
        ]));
      } else if (tag === "B") {
        let offset = body.indexOf(0) + 1;
        offset = body.indexOf(0, offset) + 1;
        const formatCount = body.readInt16BE(offset);
        offset += 2 + formatCount * 2;
        assert.equal(body.readInt16BE(offset), 1);
        offset += 2;
        const parameterLength = body.readInt32BE(offset);
        offset += 4;
        const encoded = body.subarray(offset, offset + parameterLength).toString();
        bound = JSON.parse(encoded);
        captures.push({ statement, encoded, value: bound });
        socket.write(message("2"));
      } else if (tag === "E") {
        if (bound === null || typeof bound !== "object" || Array.isArray(bound)) {
          socket.write(message("E", Buffer.concat([
            Buffer.from("S"), cstring("ERROR"), Buffer.from("C"), cstring("22023"),
            Buffer.from("M"), cstring("cannot call populate_composite on a scalar"), Buffer.from([0]),
          ])));
        } else {
          socket.write(Buffer.concat([
            message("D", Buffer.concat([i16(1), i32(Buffer.byteLength(returnedId)), Buffer.from(returnedId)])),
            message("C", cstring("INSERT 0 1")),
          ]));
        }
      } else if (tag === "S") {
        socket.write(message("Z", Buffer.from("I")));
      } else if (tag === "X") {
        socket.end();
      }
    }
  });
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const sql = postgres({
  host: "127.0.0.1", port: server.address().port,
  user: "local_fixture", database: "local_fixture", ssl: false,
  prepare: false, fetch_types: false, max: 1, connect_timeout: 2, idle_timeout: 1,
});
after(async () => {
  await sql.end({ timeout: 1 });
  for (const socket of sockets) socket.destroy();
  await new Promise(resolve => server.close(resolve));
});

const principal = {
  memory_user_id: "11111111-1111-4111-8111-111111111111",
  allowed_namespaces: ["real_life"],
};
function candidate(compat) {
  return {
    user_id: principal.memory_user_id, namespace: "real_life",
    source: compat ? "projectos-post-task" : "pandora-post-task",
    source_ref: `${compat ? "projectos" : "pandora"}-evidence:fixture-idempotency-key`,
    raw_excerpt: null, redacted_excerpt: "Bounded instruction summary", memory_type: "business_fact",
    title: "Documented instruction", summary: "Bounded instruction summary", importance: 8,
    sensitivity: "low", confidence: 0.95, should_capture: true, requires_review: true, status: "pending",
    reason: "Review required", people: [], projects: ["mcpmaster-pandoras-box"], risks: [],
    tags: ["owner_instruction", "documented"],
    metadata: { evidence_kind: "owner_instruction", proof_stage: "documented", provenance: { source_type: "user_instruction" }, privacy_scan_passed: true },
    usefulness_score: 0.9, confidence_score: 0.95, freshness_score: 1, retrieval_weight: 0.9,
    stale_status: "active", scoring_version: "evidence-v1", scored_at: "2026-12-01T04:08:00Z",
  };
}
function review(compat) {
  return {
    user_id: principal.memory_user_id, namespace: "real_life", status: "pending_review",
    candidate_type: compat ? "projectos_outcome" : "pandora_outcome", normalized_text: "Bounded instruction summary",
    evidence_snapshot: { candidateId: returnedId, evidenceKind: "owner_instruction" },
    sensitivity_snapshot: { containsSecrets: false }, namespace_snapshot: { namespaceMatch: true },
    source_metadata: { projectKey: "mcpmaster-pandoras-box" }, audit_metadata: { candidateId: returnedId },
    append_only: true, proposed_operation: "append", requires_review: true,
    source_ref: `${compat ? "projectos" : "pandora"}-evidence:fixture-idempotency-key`,
    request_hash: "a".repeat(64), fingerprint: "a".repeat(64), persistence_execution_metadata: {},
  };
}

test("pinned driver reproduces the former double-encoded scalar failure", async () => {
  const value = candidate(false);
  await assert.rejects(sql.unsafe("select $1::jsonb", [JSON.stringify(value)]), error => error.code === "22023");
  assert.equal(typeof captures.at(-1).value, "string");
  assert.deepEqual(JSON.parse(captures.at(-1).value), value);
});

test("native and compatibility capture/review inserts bind one JSONB object", async () => {
  for (const compat of [false, true]) {
    for (const [table, input, expectedColumns] of [
      ["memory_capture_candidates", candidate(compat), candidateCols],
      ["memory_review_queue_items", review(compat), reviewCols],
    ]) {
      const result = await scopedClient(sql, principal, compat).from(table).insert(input).select("id").maybeSingle();
      assert.equal(result.data.id, returnedId);
      const capture = captures.at(-1);
      assert.deepEqual(capture.value, input, "driver wire value must preserve nested objects, arrays, booleans and nulls");
      assert.equal(capture.statement, `insert into pandora_memory_native.${table} (${expectedColumns.join(",")}) select ${expectedColumns.join(",")} from jsonb_populate_record(null::pandora_memory_native.${table},$1::jsonb) on conflict do nothing returning id`);
      assert.equal(Object.hasOwn(capture.value, "id"), false, "database-generated identity remains authoritative");
      assert.equal(Object.hasOwn(capture.value, "created_at"), false, "database timestamp default remains authoritative");
    }
  }
});

test("JSON binding does not relax table, column, owner, namespace or source checks", async () => {
  const baseline = candidate(false);
  const missing = { ...baseline };
  delete missing.summary;
  const rejected = [
    ["memory_items", baseline],
    ["memory_capture_candidates", { ...baseline, injected_column: true }],
    ["memory_capture_candidates", missing],
    ["memory_capture_candidates", { ...baseline, user_id: returnedId }],
    ["memory_capture_candidates", { ...baseline, namespace: "au" }],
    ["memory_capture_candidates", { ...baseline, source: "projectos-post-task" }],
    ["memory_review_queue_items", { ...review(false), candidate_type: "projectos_outcome" }],
  ];
  for (const [table, input] of rejected) {
    const before = captures.length;
    await assert.rejects(scopedClient(sql, principal, false).from(table).insert(input).select("id").maybeSingle(), /EVIDENCE_INSERT_DENIED/);
    assert.equal(captures.length, before, "rejected inserts must never reach the driver connection");
  }
});
