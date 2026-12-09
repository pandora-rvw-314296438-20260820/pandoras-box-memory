// Only the disposable local fixture is allowed. No HTTP/provider request is made.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createNativeOwnerClient } from "../ops/memory-cutover/tokyo/functions/pandora-memory-owner-review/native-adapter.ts";
import { createOwnerReviewEndpoint } from "../ops/memory-cutover/tokyo/functions/pandora-memory-owner-review/handler.ts";

let text = "";
for await (const chunk of process.stdin) text += chunk;
const fixture = JSON.parse(text);
const config = JSON.parse(process.env.MEMORY_OWNER_TRANSPORT_TEST_CONFIG ?? "null");
if (config?.host !== "127.0.0.1" || config?.database !== "plugin_owner_lifecycle_test" || config?.username !== "postgres" || !Number.isInteger(config?.port)) throw new Error("Disposable loopback PostgreSQL fixture required");
const driverDir = process.env.PANDORA_POSTGRES_TEST_DIR;
if (!driverDir) throw new Error("Explicit pinned test driver required");
const metadata = JSON.parse(await readFile(path.join(driverDir, "package.json"), "utf8"));
if (metadata.name !== "postgres" || metadata.version !== "3.4.7") throw new Error("Exact postgres.js3.4.7 required");
const { default: postgres } = await import(pathToFileURL(path.join(driverDir, "src/index.js")).href);
const sql = postgres({ ...config, prepare: false, max: 2, connect_timeout: 5, idle_timeout: 10, onnotice() {} });
let passed = 0;
const check = (value, label) => { assert.ok(value, label); passed++; };
const common = { namespace: "real_life", project_key: "memory" };
const currentOwner = () => ({ ...fixture.owner, verified_at: new Date().toISOString() });
const verified = async () => ({ ok: true, owner: currentOwner() });
const authorization = async () => ({ ok: true, principal: fixture.principal });
const native = createNativeOwnerClient(sql);
const endpoint = createOwnerReviewEndpoint({ authorize: authorization, client: native, verifyOwner: verified });
async function invoke(payload, handler = endpoint) {
  const response = await handler(new Request("https://synthetic.invalid/owner", { method: "POST", headers: { "content-type": "application/json", "x-pandora-vercel-oidc": "synthetic-workload", "x-pandora-owner-authorization": "Bearer synthetic-human" }, body: JSON.stringify(payload) }));
  return { status: response.status, body: await response.json() };
}
const snapshotInput = candidate => ({ ...common, action: "read_review_snapshot", candidate_id: candidate.candidate_id, review_item_id: candidate.review_item_id });
const reviewInput = (candidate, snapshot) => ({
  ...snapshotInput(candidate), action: "review_candidate", decision: "approve",
  expected_fingerprint: snapshot.fingerprint, expected_snapshot_sha256: snapshot.snapshot_sha256,
  expected_review_version: snapshot.review_version, idempotency_key: "synthetic-native-owner:" + candidate.candidate_id,
  reason: "Reviewed exact synthetic evidence and source references in disposable database.", record_type: "outcome", confidence: 0.9,
});
try {
  const [identity] = await sql`select current_database() as db,current_user as actor,host(inet_server_addr()) as host,current_setting('server_version_num')::int as version`;
  assert.equal(identity.db, "plugin_owner_lifecycle_test"); assert.equal(identity.actor, "postgres"); assert.equal(identity.host, "127.0.0.1"); assert.ok(identity.version >= 170000 && identity.version < 180000);
  const principal = await native.from("pandora_service_principals").select("fixture").eq("principal_key", "pandora-mcpmaster-production").eq("is_active", true).maybeSingle();
  check(principal.error === null && principal.data.subject === fixture.principal.subject, "actual workload lookup is fixed and parameter-independent");
  const first = await invoke(snapshotInput(fixture.candidates[0]));
  check(first.status === 200 && first.body.snapshot.fingerprint === fixture.candidates[0].fingerprint, "actual owner snapshot passes Edge contract with persisted metadata");
  const request = reviewInput(fixture.candidates[0], first.body.snapshot);
  const approved = await invoke(request);
  check(approved.status === 200 && approved.body.receipt.canonical_memory_written === true, "actual JSONB binding appends and returns a committed receipt");
  const receipt = approved.body.receipt;
  const [stored] = await sql`select m.id::text,m.content_hash,m.lifecycle_version,r.status,r.requires_review from pandora_memory_native.memory_items m join pandora_memory_native.memory_review_queue_items r on r.id=${request.review_item_id}::uuid where m.id=${receipt.memory_item_id}::uuid`;
  check(stored?.content_hash === receipt.content_hash && stored.lifecycle_version === 1 && stored.status === "approved_for_append" && stored.requires_review === true, "separate connection observes committed canonical/review lineage");
  const replay = await invoke(request);
  check(replay.status === 200 && replay.body.receipt.receipt_id === receipt.receipt_id && replay.body.receipt.idempotent_replay === true, "real retry reconciles one durable receipt");
  const changed = await invoke({ ...request, reason: "Different synthetic reason with the same review identifier." });
  check(changed.status === 409 && changed.body.error === "owner_review_conflict" && changed.body.receipt === undefined, "changed replay cannot overwrite or return new canon");
  const read = { ...common, action: "read_review_receipt", idempotency_key: request.idempotency_key };
  const readback = await invoke(read);
  check(readback.status === 200 && readback.body.found && readback.body.receipt.receipt_id === receipt.receipt_id, "exact receipt readback works from committed native state");
  await sql`update pandora_memory_native.pandora_project_grants set can_propose=false where id=${fixture.grant_id}::uuid`;
  check((await invoke(snapshotInput(fixture.candidates[1]))).status === 403 && (await invoke(read)).status === 200, "proposal revocation denies new review but permits read-only reconciliation");
  await sql`update pandora_memory_native.pandora_project_grants set can_propose=true where id=${fixture.grant_id}::uuid`;
  await sql`update pandora_memory_native.pandora_service_principals set scopes=array['memory:read'] where principal_key='pandora-mcpmaster-production'`;
  check((await invoke(snapshotInput(fixture.candidates[1]))).status === 403 && (await invoke(read)).status === 200, "current database write-scope revocation cannot be bypassed with stale workload input");
  await sql`update pandora_memory_native.pandora_service_principals set scopes=array['memory:read','memory:write'] where principal_key='pandora-mcpmaster-production'`;
  const unbound = createOwnerReviewEndpoint({ authorize: authorization, client: native, verifyOwner: async () => ({ ok: true, owner: { ...currentOwner(), auth_subject: "33333333-3333-4333-8333-333333333333" } }) });
  check((await invoke(snapshotInput(fixture.candidates[1]), unbound)).status === 403, "independent verified owner still needs exact native human binding");
  const second = await invoke(snapshotInput(fixture.candidates[1]));
  assert.equal(second.status, 200);
  const secondRequest = reviewInput(fixture.candidates[1], second.body.snapshot);
  const [before] = await sql`select count(*)::int as total from pandora_memory_native.memory_items`;
  const failBeforeCommit = createNativeOwnerClient({ begin: callback => sql.begin(async tx => { await callback(tx); throw new Error("synthetic connection/commit boundary failure"); }) });
  const failing = createOwnerReviewEndpoint({ authorize: authorization, client: failBeforeCommit, verifyOwner: verified });
  const failed = await invoke(secondRequest, failing);
  const [after] = await sql`select count(*)::int as total from pandora_memory_native.memory_items`;
  const [pending] = await sql`select status,lifecycle_version from pandora_memory_native.memory_review_queue_items where id=${secondRequest.review_item_id}::uuid`;
  check(failed.status === 503 && failed.body.outcome_unknown && !failed.body.receipt && before.total === after.total && pending.status === "pending_review" && pending.lifecycle_version === 0, "transaction failure after function result cannot acknowledge or leave a partial write");
  const [role] = await sql`select current_user as actor,current_setting('role',true) as role`;
  check(role.actor === "postgres" && role.role === "none", "SET LOCAL executor role cannot survive transaction/pool reuse");
  console.log(`PASS: ${passed} actual postgres.js3.4.7 / PostgreSQL17 owner transport checks; only disposable synthetic rows used.`);
} finally { await sql.end({ timeout: 5 }); }
