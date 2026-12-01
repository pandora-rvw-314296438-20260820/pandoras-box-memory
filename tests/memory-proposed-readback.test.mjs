import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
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
  for (const patch of mutations) assert.deepEqual(sanitizeProposedRows([{ ...raw, ...patch }], input), [], JSON.stringify(patch));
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
