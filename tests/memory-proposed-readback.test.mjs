import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { searchMemory } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/handler.ts";
import { readProposedCandidatesWith, sanitizeProposedRows } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/proposed-candidate-read.ts";

const projectId = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const projectKey = "mcpmaster-pandoras-box";
const userId = "0a436417-517f-461f-819f-08f66899cdda";
const candidateId = "65afc73e-b03a-4c2e-9f48-2bdd331429e1";
const otherId = "11c142db-34d5-4dd0-b806-c2684503d183";
const principal = {
  issuer: "https://oidc.vercel.com/fixture", audience: "https://vercel.com/fixture",
  subject: "owner:fixture:project:mcpmaster:environment:production",
  owner_id: "team_fixture", project_id: "prj_fixture", project_name: "mcpmaster",
  environment: "production", memory_user_id: userId, allowed_namespaces: ["real_life"],
  scopes: ["memory:read"], is_active: true,
};
const input = { principal, namespace: "real_life", projectId, projectKey, terms: ["connector"], maxItems: 5 };
const sourceRef = `pandora-evidence:${projectId}:owner-instruction-20261201`;
const raw = {
  id: candidateId, user_id: userId, namespace: "real_life", project_id: projectId, project_key: projectKey,
  title: "Owner connector preference", summary: "Use the selected memory connector.",
  status: "pending", requires_review: true, raw_excerpt: null, source: "pandora-post-task", source_ref: sourceRef,
  should_capture: true, stale_status: "active", sensitivity: "low",
  created_at: "2026-12-01T03:30:00.000Z", proof_stage: "documented", evidence_kind: "owner_instruction",
  intake_kind: "pandora_evidence_candidate_v1", idempotency_key: "owner-instruction-20261201",
  fingerprint: "a".repeat(64), privacy_scan_passed: true,
  review_item_id: otherId, review_user_id: userId, review_namespace: "real_life",
  review_status: "pending_review", review_requires_review: true, review_candidate_type: "pandora_outcome",
  review_source_ref: sourceRef, review_fingerprint: "a".repeat(64), review_candidate_id: candidateId,
  review_project_id: projectId, review_project_key: projectKey,
};
const proposed = () => sanitizeProposedRows([raw], input)[0];

function fakeClient({ canPropose = true, rows = [proposed()], error = null } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const filters = {};
      const q = {
        select() { return q; }, eq(k, v) { filters[k] = v; return q; }, is(k, v) { filters[k] = v; return q; },
        async maybeSingle() {
          if (table === "pandora_projects") return { data: { id: projectId, project_key: projectKey, memory_namespace: "real_life", lifecycle_status: "active" }, error: null };
          if (table === "pandora_project_grants") {
            assert.equal(filters.principal_key, "pandora-mcpmaster-production");
            assert.equal(filters.environment, "production");
            assert.equal(filters.project_id, projectId);
            assert.equal(filters.can_read, true);
            assert.equal(filters.revoked_at, null);
            return { data: { project_id: projectId, allowed_record_types: ["architecture"], can_propose: canPropose }, error: null };
          }
          throw new Error(`unexpected table ${table}`);
        },
      };
      return q;
    },
    async rpc(name) {
      if (name === "memory_context_pack_v2") return { data: null, error: null };
      if (name === "memory_pandora_search_scoped_v1") return { data: [], error: null };
      throw new Error(`unexpected rpc ${name}`);
    },
    async readProposedCandidates(scope) { calls.push(scope); return { data: rows, error }; },
  };
}
const body = (extra = {}) => ({ namespace: "real_life", project_key: projectKey, query: "connector", max_items: 5, ...extra });

test("default search never reads or exposes pending evidence", async () => {
  const client = fakeClient();
  const response = await searchMemory(body(), principal, client);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.proposed_records, []);
  assert.equal(client.calls.length, 0);
});

test("opt-in search returns pending evidence separately, without promoting any approved count", async () => {
  const client = fakeClient();
  const response = await searchMemory(body({ include_proposed: true }), principal, client);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.proposed_records[0].id, candidateId);
  assert.equal(result.proposed_records[0].approved, false);
  assert.equal(result.proposed_records[0].canonical, false);
  assert.deepEqual(result.canonical_records, []);
  assert.deepEqual(result.approved_memory_item_ids, []);
  assert.equal(result.approved_record_count, 0);
  assert.equal(client.calls[0].principal, principal);
  assert.equal(client.calls[0].projectId, projectId);
});

test("documented context is recalled only at documented proof and remains separate from canonical results", async () => {
  const documented = { ...raw, evidence_kind: "documented_context" };
  const rows = sanitizeProposedRows([documented], input);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].evidence_kind, "documented_context");
  assert.equal(rows[0].proof_stage, "documented");
  for (const proof_stage of ["implemented", "tested", "deployed", "production_verified"]) {
    assert.deepEqual(sanitizeProposedRows([{ ...documented, proof_stage }], input), []);
  }
  const response = await searchMemory(body({ include_proposed: true }), principal, fakeClient({ rows }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.proposed_records[0].evidence_kind, "documented_context");
  assert.equal(result.proposed_records[0].status, "pending_review");
  assert.equal(result.proposed_records[0].approved, false);
  assert.equal(result.proposed_records[0].canonical, false);
  assert.deepEqual(result.canonical_records, []);
  assert.deepEqual(result.approved_memory_item_ids, []);
  assert.equal(result.approved_record_count, 0);
});

test("proposed read requires a proposal grant, and invalid opt-in values do not widen access", async () => {
  for (const include_proposed of ["true", 1, null]) {
    const client = fakeClient();
    assert.equal((await searchMemory(body({ include_proposed }), principal, client)).status, 400);
    assert.equal(client.calls.length, 0);
  }
  const client = fakeClient({ canPropose: false });
  const denied = await searchMemory(body({ include_proposed: true }), principal, client);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, "proposed_not_allowed");
  assert.equal(client.calls.length, 0);
});

test("a missing read adapter or a bad adapter result fails closed", async () => {
  const unavailable = fakeClient();
  delete unavailable.readProposedCandidates;
  assert.equal((await searchMemory(body({ include_proposed: true }), principal, unavailable)).status, 503);
  for (const patch of [{ namespace: "au" }, { project_id: otherId }, { approved: true }, { canonical: true }, { status: "approved" }]) {
    const client = fakeClient({ rows: [{ ...proposed(), ...patch }] });
    assert.equal((await searchMemory(body({ include_proposed: true }), principal, client)).status, 503);
  }
});

test("candidate isolation rejects other users, namespaces, projects, sources and broken review linkage", () => {
  const mutations = [
    { user_id: otherId }, { review_user_id: otherId }, { namespace: "au" }, { review_namespace: "au" },
    { project_id: otherId }, { project_key: "other-project" }, { review_project_id: otherId }, { review_project_key: "other-project" },
    { source: "unreviewed-chat-import" }, { review_candidate_type: "projectos_outcome" },
    { review_candidate_id: otherId }, { review_source_ref: "other-source" }, { review_fingerprint: "b".repeat(64) },
    { status: "approved" }, { review_status: "rejected" }, { requires_review: false },
    { review_requires_review: false }, { raw_excerpt: "unredacted content" }, { privacy_scan_passed: false },
    { should_capture: false }, { stale_status: "stale" }, { sensitivity: "private" },
    { evidence_kind: "unknown" }, { proof_stage: "production_verified" },
  ];
  for (const evidence_kind of ["owner_instruction", "documented_context"]) {
    for (const patch of mutations) assert.deepEqual(sanitizeProposedRows([{ ...raw, evidence_kind, ...patch }], input), [], JSON.stringify(patch));
  }
  assert.deepEqual(sanitizeProposedRows([raw], { ...input, terms: ["unmatched"] }), []);
  assert.equal(sanitizeProposedRows([raw, raw], input).length, 1);
});

test("compatibility evidence is allowed only with its matching source, intake and review type", () => {
  const ref = sourceRef.replace("pandora-evidence:", "projectos-evidence:");
  const compat = { ...raw, source: "projectos-post-task", intake_kind: "projectos_evidence_candidate_v1", review_candidate_type: "projectos_outcome", source_ref: ref, review_source_ref: ref };
  assert.equal(sanitizeProposedRows([compat], input).length, 1);
  assert.deepEqual(sanitizeProposedRows([{ ...compat, intake_kind: "pandora_evidence_candidate_v1" }], input), []);
});

test("native read revalidates exact runtime authority with a fixed query and bound terms", async () => {
  let captured;
  const tx = async (strings, ...values) => { captured = { text: strings.join("?"), values }; return [raw]; };
  tx.array = value => value;
  assert.equal((await readProposedCandidatesWith(tx, input)).length, 1);
  for (const fragment of [
    "principal.is_active", "principal.memory_user_id", "principal.environment", "principal.issuer", "principal.audience",
    "principal.subject", "principal.owner_id", "principal.project_id", "principal.project_name", "any(principal.scopes)",
    "any(principal.allowed_namespaces)", "grant_row.can_read and grant_row.can_propose", "grant_row.revoked_at is null",
    "project.lifecycle_status = 'active'", "r.audit_metadata->>'candidateId' = c.id::text", "r.fingerprint = c.metadata->>'fingerprint'",
    "c.user_id = principal.memory_user_id", "r.status = 'pending_review'", "limit ?::int",
  ]) assert.ok(captured.text.includes(fragment), fragment);
  const hostile = "x');drop table anything;--";
  await readProposedCandidatesWith(tx, { ...input, terms: [hostile] });
  assert.equal(captured.text.includes(hostile), false);
  assert.ok(captured.values.some(value => Array.isArray(value) && value[0] === hostile));
  assert.equal(captured.values.includes(userId), true);
  assert.equal(captured.values.includes(projectId), true);
});

test("invalid native scope fails before issuing SQL", async () => {
  let calls = 0;
  const tx = async () => { calls++; return []; };
  tx.array = value => value;
  for (const change of [{ namespace: "au" }, { maxItems: 51 }, { principal: { ...principal, scopes: [] } }, { projectId: "not-a-uuid" }]) {
    await assert.rejects(readProposedCandidatesWith(tx, { ...input, ...change }), /PROPOSED_READ_DENIED/);
  }
  assert.equal(calls, 0);
});

test("canonical and deployed search source stay aligned", async () => {
  for (const name of ["handler.ts", "proposed-candidate-read.ts"]) {
    assert.equal(
      await readFile(new URL(`../ops/memory-cutover/tokyo/functions/pandora-memory-search/${name}`, import.meta.url), "utf8"),
      await readFile(new URL(`../supabase/functions/pandora-memory-search/${name}`, import.meta.url), "utf8"),
    );
  }
});

// Exercise the real proxy with an isolated virtual clock. No real request,
// production credentials, Next server, or wall-clock delay is involved.
const proxySource = await readFile(new URL("../lib/services/pandora-memory-bridge-client.ts", import.meta.url), "utf8");
const transportSource = await readFile(new URL("../lib/http/bounded-transport.ts", import.meta.url), "utf8");
function proxyHarness(steps, { formerBudget = false } = {}) {
  let now = 0;
  let sequence = 0;
  const timers = new Map();
  const calls = [];
  const setTimer = (callback, delay) => {
    const id = ++sequence;
    timers.set(id, { at: now + delay, callback });
    return id;
  };
  const clearTimer = id => timers.delete(id);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const advance = async milliseconds => {
    const target = now + milliseconds;
    await settle();
    while (true) {
      const next = [...timers].filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])[0];
      if (!next) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].callback();
      await settle();
    }
    now = target;
    await settle();
  };
  class ClockDate extends Date { static now() { return now; } }
  class NextResponse extends Response {
    static json(value, init) { return new NextResponse(JSON.stringify(value), init); }
  }
  const fetch = (url, init) => {
    const step = steps[calls.length];
    assert.ok(step, "proxy must not issue an unexpected retry");
    calls.push({ url, init, at: now });
    return new Promise((resolve, reject) => {
      const timer = setTimer(() => {
        init.signal.removeEventListener("abort", abort);
        resolve(new Response(step.body ?? '{"ok":true}', {
          status: step.status ?? 200,
          headers: { "content-type": "application/json", ...step.headers },
        }));
      }, step.delay);
      const abort = () => {
        clearTimer(timer);
        const error = new Error("bounded fixture aborted");
        error.name = "AbortError";
        reject(error);
      };
      if (init.signal.aborted) abort();
      else init.signal.addEventListener("abort", abort, { once: true });
    });
  };
  let executable = proxySource
    .replace(/^import .* from "next\/server";\r?\n/, "")
    .replace(/import \{[\s\S]*?\} from "@\/lib\/http\/bounded-transport";\r?\n/, "")
    .replace("export async function proxyPandoraMemoryRequest", "async function proxyPandoraMemoryRequest");
  if (formerBudget) executable = executable.replace(/const TIMEOUT_MS = [0-9_]+;/, "const TIMEOUT_MS = 8_000;");
  const context = vm.createContext({
    NextResponse, Response, Headers, Date: ClockDate, Error, URL, TextEncoder, TextDecoder,
    Uint8Array, AbortController, process: { env: {} }, fetch,
    setTimeout: setTimer, clearTimeout: clearTimer,
  });
  // Keep the real stream/deadline helper on the same deterministic clock.
  const transportExecutable = transportSource.replace(/^export /gm, "");
  vm.runInContext(stripTypeScriptTypes(`${transportExecutable}\n${executable}`), context);
  return {
    calls, timers, advance,
    request(payload, options = { target: "search" }) {
      return context.proxyPandoraMemoryRequest({
        headers: new Headers({ "x-pandora-vercel-oidc": "bounded-oidc-fixture" }),
      }, payload, options);
    },
  };
}

test("proxy accepts a valid proposed read beyond the former shared eight-second budget", async () => {
  const result = { ok: true, proposed_records: [proposed()] };
  const payload = { action: "search", ...body({ include_proposed: true }) };
  // This is a deterministic example of Edge work plus transport exceeding the
  // old budget, not an assertion of the unlogged production client timing.
  const delay = 7_927 + 300;
  for (const formerBudget of [true, false]) {
    const harness = proxyHarness([{ delay, body: JSON.stringify(result) }], { formerBudget });
    const pending = harness.request(payload);
    await harness.advance(delay);
    const response = await pending;
    if (formerBudget) {
      assert.equal(response.status, 504);
      assert.equal((await response.json()).error, "bridge_timeout");
    } else {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), result);
      const { url, init } = harness.calls[0];
      assert.equal(url, "https://xyefkykwuppbweabvvmk.supabase.co/functions/v1/pandora-memory-search");
      assert.equal(init.headers["x-pandora-vercel-oidc"], "bounded-oidc-fixture");
      assert.equal(Object.hasOwn(init.headers, "authorization"), false);
      assert.equal(init.redirect, "error");
      assert.equal(init.cache, "no-store");
      assert.deepEqual(JSON.parse(init.body), payload);
    }
    assert.equal(harness.calls.length, 1);
    assert.equal(harness.timers.size, 0);
  }
});

test("proxy aborts a stalled read at the single fifteen-second total deadline", async () => {
  const harness = proxyHarness([{ delay: 60_000 }]);
  let completed = false;
  const pending = harness.request({ action: "search", ...body({ include_proposed: true }) });
  pending.then(() => { completed = true; });
  await harness.advance(14_999);
  assert.equal(completed, false);
  assert.equal(harness.calls[0].init.signal.aborted, false);
  await harness.advance(1);
  const response = await pending;
  assert.equal(response.status, 504);
  assert.equal((await response.json()).error, "bridge_timeout");
  assert.equal(harness.calls[0].init.signal.aborted, true);
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.timers.size, 0);
});

test("read retries share the same fifteen-second budget instead of resetting it", async () => {
  const harness = proxyHarness([
    { delay: 6_000, status: 503, headers: { "retry-after": "0" } },
    { delay: 6_000, status: 503, headers: { "retry-after": "0" } },
    { delay: 6_000 },
  ]);
  const pending = harness.request({ action: "search", ...body() });
  await harness.advance(15_000);
  const response = await pending;
  assert.equal(response.status, 504);
  assert.equal((await response.json()).error, "bridge_timeout");
  assert.deepEqual(harness.calls.map(call => call.at), [0, 6_000, 12_000]);
  assert.equal(harness.calls[2].init.signal.aborted, true);
  assert.equal(harness.timers.size, 0);
});

test("the longer proxy budget does not retry either candidate-write action", async () => {
  for (const action of ["submit_evidence_candidate", "submit_legacy_evidence_candidate"]) {
    const harness = proxyHarness([{ delay: 9_000, status: 503, body: '{"ok":false,"error":"candidate_storage_unavailable"}' }]);
    const pending = harness.request({ action }, { target: "bridge" });
    await harness.advance(9_000);
    const response = await pending;
    assert.equal(response.status, 503);
    assert.equal(harness.calls.length, 1);
    assert.equal(harness.calls[0].url, "https://xyefkykwuppbweabvvmk.supabase.co/functions/v1/pandora-memory-evidence");
    assert.equal(harness.timers.size, 0);
  }
});

test("delayed proxy responses still enforce the existing response byte cap without retry", async () => {
  const harness = proxyHarness([{ delay: 9_000, headers: { "content-length": "500001" } }]);
  const pending = harness.request({ action: "search", ...body() });
  await harness.advance(9_000);
  const response = await pending;
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, "bridge_response_too_large");
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.timers.size, 0);
});
