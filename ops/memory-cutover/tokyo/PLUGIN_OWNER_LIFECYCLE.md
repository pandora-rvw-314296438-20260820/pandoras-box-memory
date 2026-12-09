# Native owner review and correction contract

Status: source and isolated database tests. This document does not claim a
provider migration, an activated human binding, an owner transport deployment,
or a production save/review/recall round trip.

The native schema inspected on 2026-12-09 is `pandora_memory_native` in Tokyo
project `xyefkykwuppbweabvvmk`, PostgreSQL 17.11. Its existing runtime can stage
evidence and read granted records, but cannot approve or write canonical rows.
The new lifecycle preserves that separation. The historical public-schema
migration directory must not be replayed to install this change.

## Separately reviewable artifacts

| Artifact | Effect |
| --- | --- |
| `migrations/20261209000100_plugin_owner_lifecycle.preflight.sql` | Read-only checks of engine, native tables, RLS, runtime privileges, project identity and absence of an earlier installation. |
| `migrations/20261209000100_plugin_owner_lifecycle.sql` | Creates a dedicated owner executor, empty binding registry, immutable receipts/admin audits, version columns and restricted review functions. It installs no binding and changes no project grant. |
| `migrations/20261209000100_plugin_owner_lifecycle.rollback.sql` | Removes an unused installation. It refuses after any binding, grant audit, receipt or lifecycle transition exists; it never deletes completed history. |
| `migrations/20261209000200_plugin_memory_proposal_grant.sql` | Optional, independent permission change for one exact grant. Requires the actual reviewed decision reference and SHA-256 through session settings. |
| `migrations/20261209000200_plugin_memory_proposal_grant.rollback.sql` | Restores only that audited grant delta if the current row still matches. Appends a rollback audit and retains candidates, canonical records and receipts. |

No artifact applies itself. Preflight and installation must use the verified
Tokyo account/project connection. A successful disposable test does not satisfy
that provider identity check or authorize installation.

The separate proposal-grant artifact is a compare-and-swap for grant
`13cc5399-0067-4128-ae4e-ca57bbc7e95f`, principal
`pandora-mcpmaster-production`, production, Memory project
`43f619bb-ecc2-4a9a-bd56-424325eb81ac`, namespace `real_life`. It verifies the
observed 14-class array and exact previous `updated_at`. It adds only `fact` and
`outcome`, the two classes this owner-review implementation supports, and sets
`can_propose=true`. `can_approve` remains false. Legacy classes and other grants
are preserved. A changed grant, missing decision reference or changed replay
fails closed; operators must re-review drift instead of editing the expected
baseline to make an old decision fit.

## Human identity is a distinct trust boundary

`pandora_memory_owner_executor` is NOLOGIN, NOINHERIT and NOBYPASSRLS. Only
`postgres` receives membership. The machine runtime, `anon`, `authenticated`
and `service_role` receive neither this membership nor execution rights. The
owner executor itself has no direct table read/write rights. Its three entry
points are security-definer functions with an empty search path and explicit
scope checks. Internal identity and snapshot helpers are not executable by it.

An authenticated owner transport must verify the human before entering this
role. The SQL parameters `p_auth_issuer`, `p_auth_subject` and `p_verified_at` are
assertions by that trusted transport, not a token-verification implementation.
They must never come directly from request JSON, unverified JWT claims, a
workload subject, a caller-selected database user, or a generic SQL operation.
The transport must verify current user/session status and current membership,
then set this role only in the bounded transaction that performs the exact
approved review. A successful machine plan approval is not a canonical-memory
review. The user must approve the actual snapshot, action and reason being
recorded.

An active, unrevoked, unexpired row in
`memory_owner_review_bindings_v1` must independently map the verified human
issuer/subject to the exact Memory user, project, namespace and allowed classes.
Each binding requires an authority reference, SHA-256 and expiry. The migration
leaves this table empty. The native functions accept verification times only
within five minutes, reject excessive future skew, and recheck freshness before
mutation after acquiring locks.

The 2026-12-09 bounded Auth readback established a separate identity mapping:

| Boundary | Verified metadata |
| --- | --- |
| Legacy ChatGPT identity | Issuer `https://jcyqixttuebxqqfkjonq.supabase.co/auth/v1`, client `e96182a8-4253-4ecb-b380-2521b17556d1`, subject `a0d6f184-3039-4735-8d11-63ce403636e2`. |
| Dedicated Auth identity | Project `ezevdupejriywcwqaskl`, current subject `4c47a1f5-1e00-48dc-9eb6-335b0adc5b11`, active owner membership in organization `2270b266-59da-4c39-bfd9-9f8d08352af0`. The exact user exists, is confirmed, nonanonymous, undeleted and not banned at readback. |
| Existing Memory row owner | `0a436417-517f-461f-819f-08f66899cdda`; this is a different UUID. The same UUID exists as an authenticated GitHub-provider user in the older Sydney Memory Auth project, but that is not an automatic link to the dedicated Auth user. |

The dedicated deployed legacy verifier checks the exact legacy bearer through
the legacy Auth userinfo endpoint, then checks the active administrative binding
and current dedicated membership/user. Its recovered source is the four-file
`supabase/auth-functions/pandora-mcp-legacy-auth` bundle in the gateway. A native
Memory binding still requires a separately reviewed explicit mapping to the
Memory row owner. No email matching, UUID equality assumption, permission
expansion or new identity binding was performed during this implementation.

## Review calls and transaction ordering

1. `memory_owner_candidate_v1(issuer, subject, verified_at, project, namespace,
   candidate_id, review_item_id)` returns the exact persisted review material and
   a database-generated `snapshot_sha256`. It verifies candidate/review lineage,
   privacy flags, source identifiers, fingerprint, evidence snapshots and scope.
   The hash is over PostgreSQL JSONB serialization; clients must echo the returned
   hash and must not reconstruct it using JavaScript JSON ordering.
2. The human reviews that material. The write request includes exact project,
   namespace, candidate/review IDs, fingerprint, snapshot hash, review version,
   action, idempotency key and reason. `approve` additionally requires explicit
   `record_type` (`fact` or `outcome`) and confidence. Confidence grants no authority.
   Other fields and unsupported canonical classes are rejected.
3. `memory_owner_review_v1(issuer, subject, verified_at, request)` locks the binding
   and project, takes a binding/key advisory transaction lock, and reconciles an
   existing receipt. For a new decision it locks the current workload principal
   and exact project grant, then candidate, queue item and optional correction
   target. The snapshot, version and hash must still match under those locks.
4. The trusted caller commits before sending a success response. It must set
   bounded statement/lock timeouts and return an outcome-unknown result after a
   lost response once dispatch occurred; it must not blindly retry the mutation.
5. `memory_owner_receipt_v1(issuer, subject, verified_at, project, namespace, key)`
   reconciles the durable result. Exact write replay also returns the original
   receipt; a changed request with the same key returns a conflict. The receipt
   reports the decision at that time. Current canonical eligibility is established
   by a separate current-record or candidate-receipt read.

`approve` appends a canonical M5 record, source, version and patch; records the
authenticated human actor; records a review decision and approval audit; updates
the queue/candidate status and persistence linkage; and appends the immutable
receipt in the same database transaction. An audit failure aborts all of these
changes. `reject` and `needs_clarification` record the owner decision, audit and
receipt without writing canon. Clarification requires a new snapshot/version
before any later approval.

The existing `requires_review=true`, `append_only=true` and
`proposed_operation='append'` flags remain intake provenance. Completed review
state comes from status, decision, persistence and receipt fields. Successful
append writes `persistence_status='persisted'`, `persisted_at` and
`persistence_execution_metadata.memoryItemId/projectId`; canonical metadata
includes `reviewItemId`, `candidateId` and `reviewDecisionId`. These fields match
the exact candidate-receipt read boundary.

## Corrections and history

Correction proposals bind the same three fields in candidate metadata, review
source metadata and review audit metadata:

- `correction_of`: the exact existing canonical record ID;
- `correction_expected_content_hash`: its current stored SHA-256;
- `correction_expected_version`: its current `lifecycle_version`.

Capture uses the fixed, read-only target probe in the evidence adapter, with
same-scope ownership, current approval/revocation/supersession predicates and
read/propose permissions. Review rechecks the target under `FOR UPDATE`. A
different project, namespace, user, class, hash, version or current state fails
without a canonical write. Neither capture nor review accepts an arbitrary
replacement target selected after the proposal was recorded.

An approved correction creates a new record with `correction_of=predecessor.id`.
It retains the predecessor body, hash and source evidence; appends its version,
patch and supersession audit; sets `superseded_by/at/reason`; and increments only
the predecessor's lifecycle version. The replacement begins at version 1.
Concurrent corrections to the same current predecessor have one winner. The
loser must obtain a fresh current record and new owner review; it is never
silently retargeted to the winner.

Versions, decisions, approval audits, patches and owner receipts/admin audits
reject UPDATE, DELETE and TRUNCATE. This boundary preserves durable history.
It does not add a general plugin history browser, revocation API, retention
deletion procedure or bulk canonical promotion. Those require their own scoped
contracts and tests. Runtime direct canonical writes remain denied.

## Executable proof

Run the dedicated PostgreSQL 17.11 CI service with:

```sh
python3 -m pip install 'psycopg[binary]==3.3.10'
python3 scripts/test_plugin_owner_lifecycle.py --dsn 'host=127.0.0.1 port=5432 user=postgres dbname=plugin_owner_lifecycle_test'
```

The script accepts libpq conninfo or a URL, but requires an explicit loopback
host, `postgres` and that exact disposable database name. It checks the connected
server/database identity and rejects a nonempty fixture baseline. It never
connects to a provider, enumerates secrets or destroys an existing database.

The fixture uses the actual native column/enum shapes and recorded review CHECK
constraints, with synthetic rows. Real PostgreSQL tests cover scoped human
authorization; machine/direct-write denial; strict request and evidence shapes;
snapshot/hash/version conflicts; idempotency and lost-response reconciliation;
linked append/reject/clarification; correction history; audit-failure rollback;
immutable records; simultaneous exact retries; competing approvals and
corrections; and grant revocation waiting on the active transaction. Separate
source-artifact checks exercise inert installation, unused rollback/reapply,
explicit-authority grant CAS, and non-destructive grant rollback after use.

The native read SQL harness runs first on the same empty test database and rolls
its fixture back. The lifecycle harness then makes deliberate synthetic commits
to test durability and retains them until the disposable CI service is removed.
It must not be followed by a test that assumes the database is empty.
