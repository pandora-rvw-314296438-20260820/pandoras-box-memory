import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { searchMemory as canonicalSearch } from "../supabase/functions/pandora-memory-search/handler.ts";
import { compileRetrievalQuery as canonicalCompile } from "../supabase/functions/pandora-memory-search/retrieval-query.ts";
import { searchMemory as tokyoSearch } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/handler.ts";
import { compileRetrievalQuery as tokyoCompile } from "../ops/memory-cutover/tokyo/functions/pandora-memory-search/retrieval-query.ts";

const projectId = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const projectKey = "mcpmaster-pandoras-box";
const userId = "0a436417-517f-461f-819f-08f66899cdda";
const recordId = "33e5b2de-048b-4814-b601-7d7daac7a649";
const principal = {
  issuer: "https://oidc.vercel.com/fixture",
  audience: "https://vercel.com/fixture",
  subject: "owner:fixture:project:mcpmaster:environment:production",
  owner_id: "team_fixture",
  project_id: "prj_fixture",
  project_name: "mcpmaster",
  environment: "production",
  memory_user_id: userId,
  allowed_namespaces: ["real_life"],
  scopes: ["memory:read"],
  is_active: true,
};

function fakeClient({ typed = true, denyGrant = false } = {}) {
  const calls = [];
  const logs = [];
  const types = typed ? ["fact", "failure_lesson"] : ["architecture", "decision"];
  return {
    calls,
    logs,
    from(table) {
      const filters = {};
      const q = {
        select() { return q; },
        eq(key, value) { filters[key] = value; return q; },
        is(key, value) { filters[key] = value; return q; },
        insert(row) {
          assert.equal(table, "memory_retrieval_logs");
          logs.push(structuredClone(row));
          return q;
        },
        async maybeSingle() {
          if (table === "pandora_projects") {
            assert.equal(filters.memory_namespace, "real_life");
            assert.equal(filters.lifecycle_status, "active");
            assert.equal(filters.project_key, projectKey);
            return { data: { id: projectId, project_key: projectKey }, error: null };
          }
          if (table === "pandora_project_grants") {
            assert.deepEqual(filters, {
              principal_key: "pandora-mcpmaster-production",
              project_id: projectId,
              environment: "production",
              is_active: true,
              can_read: true,
              revoked_at: null,
            });
            return {
              data: denyGrant ? null : {
                project_id: projectId,
                allowed_record_types: types,
                can_propose: false,
              },
              error: null,
            };
          }
          if (table === "memory_retrieval_logs") {
            return { data: { id: "5536b0be-cd7b-454e-ab27-57574539699d" }, error: null };
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      };
      return q;
    },
    async rpc(name, args) {
      calls.push({ name, args: structuredClone(args) });
      if (name === "memory_context_pack_v2") return { data: null, error: null };
      assert.equal(args.p_user_id, userId);
      assert.equal(args.p_namespace, "real_life");
      assert.equal(args.p_project_id, projectId);
      assert.equal(args.p_principal_key, "pandora-mcpmaster-production");
      assert.equal(args.p_environment, "production");
      if (name === "memory_pandora_search_scoped_v1") {
        assert.equal(typed, false, "typed grants must use the typed RPC");
        return { data: [], error: null };
      }
      assert.equal(name, "memory_task_context_v1");
      assert.equal(typed, true);
      return {
        data: {
          schemaVersion: "m5.task-aware-retrieval.v1",
          status: "available",
          namespace: "real_life",
          project: { id: projectId, projectKey },
          task: { intent: args.p_intent, actionMode: args.p_action_mode, terms: args.p_terms },
          authorization: {
            principalKey: "pandora-mcpmaster-production",
            environment: "production",
            canRead: true,
            allowedTypedClasses: types,
            retrievalDoesNotGrantExecutionAuthority: true,
          },
          invariants: {
            advisoryMemoryNeverAuthorizes: true,
            policiesSeparatedFromAdvisoryMemory: true,
            policyRequiresRuntimeScopeValidityRevocationValidation: true,
          },
          policyMemory: [],
          advisoryMemory: [{
            id: recordId,
            title: "Scoped fixture",
            summary: "Approved fixture evidence.",
            recordType: "fact",
            canonStatus: "soft_canon",
            authorizationEffect: "none",
          }],
          contextSha256: "a".repeat(64),
          byteSize: 1024,
        },
        error: null,
      };
    },
  };
}

const request = (extra = {}) => ({
  namespace: "real_life",
  project_key: projectKey,
  query: "deployment",
  intent: "coding_building",
  action_mode: "read_only",
  ...extra,
});

for (const [label, search, compile] of [
  ["canonical", canonicalSearch, canonicalCompile],
  ["Tokyo", tokyoSearch, tokyoCompile],
]) {
  test(`${label}: long query retains task and capability terms in the actual typed RPC`, async () => {
    const client = fakeClient();
    const response = await search(request({
      query: Array.from({ length: 40 }, (_, index) => `background${index}`).join(" "),
      current_task: "authentication persistence authorized client visibility",
      required_capabilities: ["supabase.read_project"],
    }), principal, client);
    assert.equal(response.status, 200);
    const result = await response.json();
    const call = client.calls.find(({ name }) => name === "memory_task_context_v1");
    assert.equal(call.args.p_terms.length, 12);
    for (const term of ["authentication", "persistence", "authorized", "client", "supabase", "read"]) {
      assert.ok(call.args.p_terms.includes(term), `missing reserved term ${term}`);
    }
    assert.deepEqual(call.args.p_required_capabilities, ["supabase.read_project"]);
    assert.equal(result.retrieval_mode, "m5_task_aware_bounded");
    assert.equal(result.retrieval_does_not_grant_authority, true);
    assert.equal(result.approved_record_count, 1);
    assert.deepEqual(result.approved_memory_item_ids, [recordId]);
    assert.equal(result.retrieval_query_plan.sources.query.selectedTerms, 6);
    assert.equal(result.retrieval_query_plan.sources.current_task.selectedTerms, 4);
    assert.equal(result.retrieval_query_plan.sources.required_capabilities.selectedTerms, 2);
    assert.equal(client.logs.length, 1);
    assert.deepEqual(client.logs[0].metadata.retrieval_query_plan, result.retrieval_query_plan);
  });

  test(`${label}: text after character 240 is scanned and repeated words do not waste slots`, async () => {
    const client = fakeClient();
    const response = await search(request({
      query: `${"BACKGROUND background Background ".repeat(12)}latequerymarker`,
      current_task: `${"and the ".repeat(40)}latetaskmarker`,
    }), principal, client);
    assert.equal(response.status, 200);
    const terms = client.calls.find(({ name }) => name === "memory_task_context_v1").args.p_terms;
    assert.deepEqual(terms, ["background", "latequerymarker", "latetaskmarker"]);
    assert.equal(new Set(terms).size, terms.length);
  });

  test(`${label}: unused reservations are redistributed without losing a source`, () => {
    const query = Array.from({ length: 18 }, (_, index) => `query${index}`).join(" ");
    const onlyQuery = compile({ query, mode: "task_aware" });
    assert.equal(onlyQuery.terms.length, 12);
    assert.equal(onlyQuery.descriptor.sources.query.selectedTerms, 12);
    const shared = compile({ query, currentTask: "query0 taskmarker", mode: "task_aware" });
    assert.equal(shared.terms.length, 12);
    assert.ok(shared.terms.includes("taskmarker"));
    assert.equal(shared.terms.filter((term) => term === "query0").length, 1);
    assert.equal(shared.descriptor.sources.current_task.selectedTerms, 2);
    assert.equal(shared.descriptor.omittedUniqueTerms, 7);
  });

  test(`${label}: the compiler and descriptor are bounded and do not echo raw text`, () => {
    const compiled = compile({
      query: `privatequerymarker ${"z".repeat(90)} ${"padding ".repeat(600)}`,
      currentTask: `privatetaskmarker ${"tasktext ".repeat(400)}`,
      requiredCapabilities: Array.from({ length: 20 }, (_, index) => `provider${index}.read_records`),
      mode: "task_aware",
    });
    assert.ok(compiled.terms.length <= 12);
    assert.ok(compiled.terms.every((term) => term.length >= 3 && term.length <= 64));
    assert.ok(compiled.terms.every((term) => /^[\p{L}\p{N}_.:/+-]+$/u.test(term)));
    assert.equal(compiled.descriptor.sources.query.inputTruncated, true);
    assert.equal(compiled.descriptor.sources.current_task.inputTruncated, true);
    assert.equal(compiled.descriptor.sources.required_capabilities.inputTruncated, true);
    assert.equal(compiled.descriptor.sources.query.clippedTermCount, 1);
    const descriptor = JSON.stringify(compiled.descriptor);
    for (const raw of ["privatequerymarker", "privatetaskmarker", "provider0", "read_records"]) {
      assert.ok(!descriptor.includes(raw));
    }
    assert.ok(Buffer.byteLength(descriptor) < 1024);
  });

  test(`${label}: Unicode term clipping preserves complete characters and SQL character limits`, () => {
    const supplementaryLetter = String.fromCodePoint(0x10428);
    const compiled = compile({
      query: `a${supplementaryLetter.repeat(70)} ${supplementaryLetter.repeat(2)} ＲＯＬＬＢＡＣＫ`,
      mode: "query_only",
    });
    assert.equal([...compiled.terms[0]].length, 64);
    assert.ok(/^[\p{L}\p{N}]+$/u.test(compiled.terms[0]));
    assert.ok(!compiled.terms.includes(supplementaryLetter.repeat(2)));
    assert.ok(compiled.terms.includes("rollback"));
    assert.equal(compiled.descriptor.sources.query.clippedTermCount, 1);
  });

  test(`${label}: changing only the current task changes the real retrieval log hash`, async () => {
    async function getLog(extra) {
      const client = fakeClient();
      const response = await search(request(extra), principal, client);
      assert.equal(response.status, 200);
      assert.equal(client.logs.length, 1);
      return client.logs[0];
    }
    const first = await getLog({ current_task: "Review authentication", required_capabilities: ["github.read", "supabase.read"] });
    const second = await getLog({ current_task: "Review persistence", required_capabilities: ["github.read", "supabase.read"] });
    const equivalent = await getLog({
      query: "  DEPLOYMENT  ", current_task: "  REVIEW   authentication  ",
      required_capabilities: ["supabase.read", "github.read", "github.read"],
    });
    assert.match(first.query_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(first.query_hash, second.query_hash);
    assert.equal(first.query_hash, equivalent.query_hash);
    assert.ok(!JSON.stringify(first.metadata).includes("Review authentication"));
  });

  test(`${label}: legacy grants keep query-only retrieval and current RPC response fields`, async () => {
    const client = fakeClient({ typed: false });
    const response = await search(request({
      query: "architecture Architecture decision",
      current_task: "taskmarker",
      required_capabilities: ["supabase.read_project"],
    }), principal, client);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(client.calls.find(({ name }) => name === "memory_pandora_search_scoped_v1").args.p_terms, ["architecture", "decision"]);
    assert.equal(client.calls.some(({ name }) => name === "memory_task_context_v1"), false);
    assert.equal(result.retrieval_query_plan.mode, "query_only");
    assert.equal(result.retrieval_query_plan.sources.current_task.enabled, false);
    assert.deepEqual(result.allowed_typed_classes, []);
    assert.deepEqual(result.canonical_records, []);
    assert.deepEqual(result.proposed_records, []);
    assert.equal(result.task_context, null);
  });

  test(`${label}: scope and grant denial still prevent every retrieval RPC`, async () => {
    const deniedScope = fakeClient();
    const scopeResponse = await search(request(), { ...principal, scopes: [] }, deniedScope);
    assert.equal(scopeResponse.status, 403);
    assert.equal((await scopeResponse.json()).error, "scope_not_allowed");
    assert.equal(deniedScope.calls.length, 0);
    const deniedGrant = fakeClient({ denyGrant: true });
    const grantResponse = await search(request(), principal, deniedGrant);
    assert.equal(grantResponse.status, 403);
    assert.equal((await grantResponse.json()).error, "project_not_allowed");
    assert.equal(deniedGrant.calls.length, 0);
    assert.equal(deniedGrant.logs.length, 0);
  });
}

test("canonical and Tokyo source copies have exact handler and compiler parity", async () => {
  const canonical = new URL("../supabase/functions/pandora-memory-search/", import.meta.url);
  const tokyo = new URL("../ops/memory-cutover/tokyo/functions/pandora-memory-search/", import.meta.url);
  for (const file of ["handler.ts", "retrieval-query.ts"]) {
    assert.equal(await readFile(new URL(file, canonical), "utf8"), await readFile(new URL(file, tokyo), "utf8"), file);
  }
});
