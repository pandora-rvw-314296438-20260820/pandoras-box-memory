import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const next = require("next/server");
const root = fileURLToPath(new URL("../", import.meta.url));
const EDGE = "ops/memory-cutover/tokyo/functions/pandora-memory-owner-review";
const ROUTE = "app/api/pandora/memory/owner-review/route.ts";
const WEB = "lib/services/pandora-memory-owner-client.ts";
const base = Date.parse("2026-12-09T12:00:00Z");
const projectId = "43f619bb-ecc2-4a9a-bd56-424325eb81ac";
const candidateId = "65afc73e-b03a-4c2e-9f48-2bdd331429e1";
const reviewId = "11c142db-34d5-4dd0-b806-c2684503d183";
const itemId = "33e5b2de-048b-4814-b601-7d7daac7a649";
const otherId = "33333333-3333-4333-8333-333333333333";
const fingerprint = "a".repeat(64);
const principal = {
  issuer: "https://oidc.vercel.com/fixture", audience: "https://vercel.com/fixture",
  subject: "owner:fixture:project:mcpmaster:environment:production",
  owner_id: "team_fixture", project_id: "prj_fixture", project_name: "mcpmaster",
  environment: "production", memory_user_id: "0a436417-517f-461f-819f-08f66899cdda",
  allowed_namespaces: ["real_life"], scopes: ["memory:read", "memory:write"], is_active: true,
};
const owner = {
  ok: true, auth_issuer: "https://ezevdupejriywcwqaskl.supabase.co/auth/v1", auth_subject: otherId,
  organization_id: "2270b266-59da-4c39-bfd9-9f8d08352af0", role: "owner",
  verified_at: new Date(base).toISOString(), authentication: "dedicated_oauth",
};
const scope = { projectId, projectKey: "memory", namespace: "real_life" };
const snapshotRequest = { action: "read_review_snapshot", namespace: "real_life", project_key: "memory", candidate_id: candidateId, review_item_id: reviewId };
const reviewRequest = { ...snapshotRequest, action: "review_candidate", decision: "approve", expected_fingerprint: fingerprint, expected_snapshot_sha256: fingerprint, expected_review_version: 0, idempotency_key: "synthetic-owner-review-0001", reason: "Reviewed the bounded synthetic evidence and exact source references.", record_type: "outcome", confidence: 0.9 };
const receiptRequest = { action: "read_review_receipt", namespace: "real_life", project_key: "memory", idempotency_key: reviewRequest.idempotency_key };
const snapshot = { candidate_id: candidateId, review_item_id: reviewId, memory_user_id: principal.memory_user_id, project_id: projectId, project_key: "memory", namespace: "real_life", title: "Synthetic fixture", summary: "Bounded synthetic evidence for owner review.", source_ref: "synthetic:source", claim: "Synthetic verified outcome.", proof_stage: "tested", evidence_kind: "verified_build", evidence_refs: [{ type: "verification_run", ref: "synthetic:verification" }], provenance: {}, review_status: "pending_review", candidate_status: "pending", fingerprint, review_version: 0, requires_review: true, candidate_metadata: {}, review_evidence: {}, review_source: {}, snapshot_sha256: fingerprint };
const receipt = { ok: true, receipt_id: otherId, candidate_id: candidateId, review_item_id: reviewId, review_decision_id: otherId, project_id: projectId, namespace: "real_life", status: "approved", memory_item_id: itemId, content_hash: fingerprint, lifecycle_version: 1, review_version: 1, correction_of: null, canonical_memory_written: true, idempotency_key: reviewRequest.idempotency_key, idempotent_replay: false, committed_at: owner.verified_at };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const resultFor = input => input.action === "read_review_snapshot" ? snapshot : input.action === "read_review_receipt" ? { found: true, receipt } : receipt;

function harness(upstream) {
  let now = 0, sequence = 0;
  const timers = new Map(), calls = [], cache = new Map();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const advance = async ms => {
    const target = now + ms;
    await flush();
    for (;;) {
      const task = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!task) break;
      now = task[1].at; timers.delete(task[0]); task[1].callback(); await flush();
    }
    now = target; await flush();
  };
  class ClockDate extends Date { static now() { return base + now; } }
  const context = vm.createContext({
    Error, TypeError, URL, Headers, Request, Response, ReadableStream, Uint8Array,
    TextEncoder, TextDecoder, AbortController, AbortSignal, Date: ClockDate,
    setTimeout: (callback, delay = 0) => { const id = ++sequence; timers.set(id, { at: now + delay, callback }); return id; },
    clearTimeout: id => timers.delete(id),
    fetch: (url, init) => { calls.push({ url, init, at: now }); assert.ok(upstream, "unexpected network call"); return upstream(url, init, calls.length); },
  });
  function load(relative) {
    const filename = path.resolve(root, relative);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} }; cache.set(filename, module);
    const code = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: filename }).outputText;
    const localRequire = specifier => {
      if (specifier === "next/server") return next;
      if (specifier.startsWith("@/")) return load(`${specifier.slice(2)}.ts`);
      if (specifier.startsWith("./")) return load(path.relative(root, path.resolve(path.dirname(filename), specifier)));
      throw new Error(`Unexpected runtime dependency: ${specifier}`);
    };
    vm.runInContext(`(function(require,module,exports){${code}\n})`, context, { filename })(localRequire, module, module.exports);
    return module.exports;
  }
  return { load, calls, timers, advance, flush };
}
function request(input = snapshotRequest, { workload = true, human = true, headers = {}, signal, url = "https://memory.invalid/api/owner" } = {}) {
  return new next.NextRequest(url, { method: "POST", headers: { "content-type": "application/json", ...(workload ? { "x-pandora-vercel-oidc": "synthetic-workload" } : {}), ...(human ? { "x-pandora-owner-authorization": "Bearer synthetic-human" } : {}), ...headers }, body: typeof input === "string" ? input : JSON.stringify(input), signal });
}
function endpoint(h, { authorization = { ok: true, principal }, verification, data, error = null, mutationDispatched = false, execute } = {}) {
  const events = [];
  const client = { from() { throw new Error("Unexpected unmocked lookup"); }, execute: execute ?? (async input => { events.push("database"); return { data: data === undefined ? resultFor(input) : data, scope, error, mutationDispatched }; }) };
  const options = { authorize: async () => { events.push("workload"); return authorization; }, client };
  if (verification !== null) options.verifyOwner = async () => { events.push("owner"); return verification ?? { ok: true, owner }; };
  return { call: h.load(`${EDGE}/handler.ts`).createOwnerReviewEndpoint(options), events };
}
async function body(response) { return { status: response.status, body: await response.json() }; }

test("owner snapshot, decision and receipt return distinct exact bounded envelopes", async () => {
  for (const input of [snapshotRequest, reviewRequest, receiptRequest]) {
    const h = harness(), e = endpoint(h);
    const result = await body(await e.call(request(input)));
    assert.equal(result.status, 200);
    assert.equal(result.body.schema_version, "memory.owner-review-transport.v1");
    assert.equal(result.body.project_id, projectId);
    assert.deepEqual(e.events, ["workload", "owner", "database"]);
    assert.equal(result.body.canonical_memory_written, undefined);
    if (input.action !== "review_candidate") assert.equal(result.body.mutation_performed, false);
    if (input.action === "read_review_snapshot") assert.equal(result.body.snapshot.snapshot_sha256, fingerprint);
    else assert.equal(result.body.receipt.canonical_memory_written, true);
    assert.equal(h.timers.size, 0);
  }
});

test("both credentials are required before body/auth/database work", async () => {
  for (const options of [{ workload: false }, { human: false }, { headers: { "x-pandora-owner-authorization": "Bearer " + "x".repeat(8193) } }]) {
    const h = harness(), e = endpoint(h);
    assert.equal((await e.call(request(snapshotRequest, options))).status, 401);
    assert.deepEqual(e.events, []);
  }
});

test("strict request/actor/version/privacy checks fail before identity or database dispatch", async () => {
  for (const input of [
    { ...reviewRequest, actor: "owner" }, { ...reviewRequest, auth_subject: otherId },
    { ...reviewRequest, expected_review_version: -1 }, { ...reviewRequest, expected_review_version: 2147483648 },
    { ...reviewRequest, decision: "approve", record_type: "policy" },
    { ...reviewRequest, decision: "reject" }, { ...reviewRequest, confidence: "0.9" },
    { ...reviewRequest, action: ["review_candidate"] }, { ...reviewRequest, namespace: ["real_life"] },
    { ...reviewRequest, decision: ["approve"] }, { ...reviewRequest, record_type: ["outcome"] },
    { ...reviewRequest, reason: "Contact synthetic" + "@example.invalid before proceeding" },
    { ...reviewRequest, reason: "api%5Fkey%3D" + "synthetic-token-value" },
    { ...reviewRequest, reason: "api\\u005fkey=" + "synthetic-token-value" },
    { ...snapshotRequest, candidate_id: "not-a-uuid" },
    { ...receiptRequest, candidate_id: candidateId },
  ]) {
    const h = harness(), e = endpoint(h);
    const result = await body(await e.call(request(input)));
    assert.equal(result.status, 400);
    assert.deepEqual(e.events, []);
    assert.doesNotMatch(JSON.stringify(result.body), /synthetic-token-value|example.invalid/);
  }
});

test("failed workload authorization and denied namespace never invoke human verifier", async () => {
  const h = harness(), denied = endpoint(h, { authorization: { ok: false, error: json({ ok: false, error: "identity_not_allowed" }, 403) } });
  assert.equal((await denied.call(request())).status, 403);
  assert.deepEqual(denied.events, ["workload"]);
  const scoped = endpoint(h);
  assert.equal((await scoped.call(request({ ...snapshotRequest, namespace: "au" }))).status, 403);
  assert.deepEqual(scoped.events, ["workload"]);
});

test("a receipt can reconcile after proposal permission loss while snapshot/review cannot", async () => {
  const auth = { ok: true, principal: { ...principal, scopes: ["memory:read"] } };
  for (const input of [snapshotRequest, reviewRequest, receiptRequest]) {
    const e = endpoint(harness(), { authorization: auth });
    assert.equal((await e.call(request(input))).status, input.action === "read_review_receipt" ? 200 : 403);
  }
});

test("human verifier receives only fixed target, exact workload and separate bearer", async () => {
  const h = harness((url, init) => {
    assert.equal(url, "https://ezevdupejriywcwqaskl.supabase.co/functions/v1/pandora-memory-owner-auth");
    assert.equal(init.redirect, "error"); assert.equal(init.body, "{}");
    assert.equal(init.headers.authorization, "Bearer synthetic-workload");
    assert.equal(init.headers["x-pandora-owner-authorization"], "Bearer synthetic-human");
    assert.equal(init.headers.cookie, undefined); assert.equal(init.headers.origin, undefined);
    return json(owner);
  });
  const e = endpoint(h, { verification: null });
  assert.equal((await e.call(request(snapshotRequest, { headers: { cookie: "never-forward" } }))).status, 200);
  assert.equal(h.calls.length, 1); assert.deepEqual(e.events, ["workload", "database"]);
});

test("invalid, stale, foreign, non-owner or overbroad verifier responses never reach SQL", async () => {
  for (const patch of [
    { auth_issuer: "https://foreign.invalid/auth/v1" }, { auth_subject: "wrong" },
    { organization_id: otherId }, { role: "admin" }, { ok: false },
    { verified_at: new Date(base - 300001).toISOString() }, { verified_at: new Date(base + 60001).toISOString() },
    { authentication: "unverified_jwt" }, { raw_token: "never accepted" },
    { authentication: ["dedicated_oauth"] },
  ]) {
    const h = harness(() => json({ ...owner, ...patch })), e = endpoint(h, { verification: null });
    assert.equal((await e.call(request())).status, 503); assert.deepEqual(e.events, ["workload"]);
  }
});

test("verifier stalls and body stalls are actually bounded and never start a review", async () => {
  for (const upstream of [() => new Promise(() => {}), () => new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "application/json" } })]) {
    const h = harness(upstream), e = endpoint(h, { verification: null });
    const pending = e.call(request(reviewRequest)); await h.advance(11001);
    const result = await body(await pending);
    assert.equal(result.status, 504); assert.equal(result.body.outcome_unknown, undefined);
    assert.deepEqual(e.events, ["workload"]);
    assert.equal(h.calls.length, 1); assert.equal(h.timers.size, 0);
  }
});

test("database rejections are sanitized; uncertain dispatched decisions require receipt reconciliation", async () => {
  for (const [code, status, unknown] of [["40001", 409, false], ["23505", 409, false], ["42501", 403, false], ["57014", 504, true], ["CONNECTION_LOST", 503, true]]) {
    const e = endpoint(harness(), { error: { code, message: "never echo private error" }, mutationDispatched: true });
    const result = await body(await e.call(request(reviewRequest)));
    assert.equal(result.status, status); assert.equal(result.body.outcome_unknown === true, unknown);
    assert.doesNotMatch(JSON.stringify(result.body), /private error|CONNECTION_LOST/);
  }
});

test("malformed or foreign committed receipts fail closed without pretending rollback", async () => {
  for (const patch of [{ project_id: otherId }, { candidate_id: otherId }, { review_version: 7 }, { canonical_memory_written: false }, { content_hash: "invalid" }, { private_extra: "never forward" }, { status: ["approved"] }]) {
    const e = endpoint(harness(), { data: { ...receipt, ...patch } });
    const result = await body(await e.call(request(reviewRequest)));
    assert.equal(result.status, 503); assert.equal(result.body.outcome_unknown, true);
    assert.equal(result.body.receipt, undefined);
  }
});

function fakeDriver({ grant = true, value = receipt, commitFails = false, beforeCallback } = {}) {
  const calls = [];
  const sql = { begin: async callback => {
    calls.push({ query: "BEGIN", values: [] }); beforeCallback?.();
    const tx = async (strings, ...values) => {
      const query = strings.join("?"); calls.push({ query, values });
      if (query.includes("select project.id")) return grant ? [{ project_id: projectId, project_key: "memory", memory_namespace: "real_life" }] : [];
      if (query.includes(" as value")) return [{ value }];
      return [];
    };
    tx.json = payload => ({ boundJson: payload });
    try {
      const data = await callback(tx);
      if (commitFails) throw new Error("lost commit response");
      calls.push({ query: "COMMIT", values: [] }); return data;
    } catch (error) { calls.push({ query: "ROLLBACK", values: [] }); throw error; }
  } };
  return { calls, sql };
}

test("native client rechecks and locks workload scope before separate owner executor and bound RPC", async () => {
  for (const input of [snapshotRequest, reviewRequest, receiptRequest]) {
    const h = harness(), driver = fakeDriver({ value: resultFor(input) });
    const client = h.load(`${EDGE}/native-adapter.ts`).createNativeOwnerClient(driver.sql);
    const result = await client.execute(input, principal, owner);
    assert.equal(result.error, null); assert.equal(driver.calls.at(-1).query, "COMMIT");
    const scopeCall = driver.calls.find(call => call.query.includes("select project.id"));
    assert.ok(scopeCall.query.includes("for share of project,grant_row,actor"));
    assert.ok(scopeCall.values.includes(principal.subject));
    assert.ok(scopeCall.values.includes(principal.memory_user_id));
    const ownerRole = driver.calls.findIndex(call => call.query.includes("set local role pandora_memory_owner_executor"));
    assert.ok(ownerRole > driver.calls.indexOf(scopeCall));
    const rpc = driver.calls.find(call => call.query.includes(" as value"));
    assert.ok(rpc.values.includes(owner.auth_subject)); assert.ok(rpc.values.includes(owner.auth_issuer));
    assert.doesNotMatch(rpc.query, /synthetic-owner-review|Reviewed the bounded/);
    if (input.action === "review_candidate") {
      const bound = rpc.values.find(value => value?.boundJson)?.boundJson;
      assert.equal(bound.action, "approve"); assert.equal(bound.project_id, projectId);
      assert.equal(bound.auth_subject, undefined); assert.equal(bound.decision, undefined);
    }
  }
});

test("denied native scope and cancelled queued work never switch to owner executor", async () => {
  for (const mode of ["denied", "cancelled"]) {
    const controller = new AbortController();
    const driver = fakeDriver({ grant: false, beforeCallback: mode === "cancelled" ? () => controller.abort() : undefined });
    const client = harness().load(`${EDGE}/native-adapter.ts`).createNativeOwnerClient(driver.sql);
    const result = await client.execute(reviewRequest, principal, owner, controller.signal);
    assert.equal(result.mutationDispatched, false); assert.ok(result.error);
    assert.ok(driver.calls.every(call => !call.query.includes("pandora_memory_owner_executor") && !call.query.includes("memory_owner_review_v1")));
  }
});

test("a lost commit response cannot return a successful owner receipt", async () => {
  const driver = fakeDriver({ commitFails: true });
  const client = harness().load(`${EDGE}/native-adapter.ts`).createNativeOwnerClient(driver.sql);
  const result = await client.execute(reviewRequest, principal, owner);
  assert.equal(result.data, null); assert.equal(result.mutationDispatched, true); assert.ok(result.error);
});

const webResult = input => ({ ok: true, schema_version: "memory.owner-review-transport.v1", action: input.action, namespace: "real_life", project_id: projectId, project_key: "memory", receipt });
test("fixed web route rejects actor fields, arbitrary actions and missing human authorization", async () => {
  for (const [input, options, status] of [[{ ...reviewRequest, auth_subject: otherId }, {}, 400], [{ ...reviewRequest, action: "memory_owner_binding_v1" }, {}, 400], [reviewRequest, { human: false }, 401], [reviewRequest, { headers: { origin: "https://foreign.invalid" } }, 400]]) {
    const h = harness();
    assert.equal((await h.load(ROUTE).POST(request(input, options))).status, status); assert.equal(h.calls.length, 0);
  }
});

test("web proxy forwards both credentials only to the fixed Tokyo owner endpoint", async () => {
  const h = harness((url, init) => {
    assert.equal(url, "https://xyefkykwuppbweabvvmk.supabase.co/functions/v1/pandora-memory-owner-review");
    assert.equal(init.redirect, "error"); assert.equal(init.headers["x-pandora-vercel-oidc"], "synthetic-workload");
    assert.equal(init.headers["x-pandora-owner-authorization"], "Bearer synthetic-human"); assert.equal(init.headers.authorization, undefined);
    return json(webResult(reviewRequest));
  });
  assert.equal((await h.load(ROUTE).POST(request(reviewRequest))).status, 200); assert.equal(h.calls.length, 1);
});

test("web never retries an uncertain review write and does not echo upstream details", async () => {
  for (const upstream of [() => { throw new Error("private error"); }, () => json({ ok: false, error: "private token material", details: "never echo" }, 503)]) {
    const h = harness(upstream);
    const result = await body(await h.load(ROUTE).POST(request(reviewRequest)));
    assert.equal(result.body.outcome_unknown, true); assert.equal(result.body.retryable, false);
    assert.equal(result.body.reconciliation_required, true); assert.equal(h.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(result.body), /private|never echo/);
  }
});

test("web snapshot and receipt retries share one 25-second budget", async () => {
  for (const input of [snapshotRequest, receiptRequest]) {
    const h = harness(() => json({ ok: false, error: "unavailable" }, 503));
    const pending = h.load(ROUTE).POST(request(input)); await h.advance(476);
    const result = await body(await pending); assert.equal(result.status, 503);
    assert.equal(h.calls.length, 3); assert.equal(result.body.outcome_unknown, undefined); assert.equal(h.timers.size, 0);
  }
});

test("web bounds a stalled write and actual oversized response even with false content length", async () => {
  const h = harness(() => new Promise(() => {}));
  const pending = h.load(ROUTE).POST(request(reviewRequest)); await h.advance(25001);
  const timed = await body(await pending); assert.equal(timed.status, 504); assert.equal(timed.body.outcome_unknown, true); assert.equal(h.calls.length, 1);
  const oversized = harness(() => new Response('"' + "x".repeat(66000) + '"', { headers: { "content-type": "application/json", "content-length": "1" } }));
  const result = await body(await oversized.load(ROUTE).POST(request(reviewRequest)));
  assert.equal(result.status, 502); assert.equal(result.body.outcome_unknown, true); assert.equal(oversized.calls.length, 1);
});

test("owner bundle reuses exact workload auth, transport bounds and evidence privacy checks", () => {
  const read = file => readFileSync(path.join(root, file), "utf8");
  assert.equal(read(`${EDGE}/workload-auth.ts`), read("ops/memory-cutover/tokyo/functions/pandora-memory-search/workload-auth.ts"));
  assert.equal(read(`${EDGE}/bounded-transport.ts`), read("lib/http/bounded-transport.ts"));
  const evidence = read("ops/memory-cutover/tokyo/functions/pandora-memory-evidence/evidence-intake.ts");
  const privacy = read(`${EDGE}/privacy.ts`);
  assert.ok(privacy.includes(evidence.slice(evidence.indexOf("const decodeEvidencePrivacyText ="), evidence.indexOf("const evidenceSensitiveReason ="))));
  for (const name of readdirSync(path.join(root, EDGE))) assert.equal(read(`${EDGE}/${name}`), read(`supabase/functions/pandora-memory-owner-review/${name}`));
});
