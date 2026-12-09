#!/usr/bin/env python3
"""Exercise the real native SQL in an empty, disposable PostgreSQL 17 database.

Requires psycopg[binary]==3.3.10. No provider calls or production credentials.
Only an explicit loopback DSN for plugin_owner_lifecycle_test is accepted.
The fixture intentionally includes no production memory or Auth row contents.
"""

from __future__ import annotations

import argparse
import copy
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hashlib
import ipaddress
import json
from pathlib import Path
import threading
import time
import unittest
import uuid

import psycopg
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "ops/memory-cutover/tokyo/migrations"
FIXTURES = ROOT / "tests/plugin-owner-lifecycle"
NATIVE = "pandora_memory_native"
PROJECT = "43f619bb-ecc2-4a9a-bd56-424325eb81ac"
OTHER_PROJECT = "33333333-3333-4333-8333-333333333333"
MEMORY_USER = "0a436417-517f-461f-819f-08f66899cdda"
GRANT_ID = "13cc5399-0067-4128-ae4e-ca57bbc7e95f"
ISSUER = "https://abcdefghijklmnopqrst.supabase.co/auth/v1"
DSN = ""
SCRIPT_CHECKS: list[str] = []
TABLES = ["memory_items", "memory_sources", "memory_review_queue_decisions",
          "memory_patches", "pandora_memory_record_versions", "pandora_approval_audits",
          "memory_owner_review_receipts_v1"]


def checked_dsn(raw: str) -> str:
    params = conninfo_to_dict(raw)
    if (params.get("dbname") != "plugin_owner_lifecycle_test"
            or params.get("host") not in {"127.0.0.1", "::1"}
            or (params.get("hostaddr") and params["hostaddr"] not in {"127.0.0.1", "::1"})
            or params.get("service") or params.get("user") != "postgres"):
        raise ValueError("An explicit loopback postgres DSN for plugin_owner_lifecycle_test is required")
    params["connect_timeout"] = "5"
    params["options"] = "-c statement_timeout=10000 -c lock_timeout=3000 -c timezone=UTC"
    return make_conninfo(**params)


def connection(*, autocommit=False):
    return psycopg.connect(DSN, autocommit=autocommit)


def script(c, name):
    try:
        c.execute((MIGRATIONS / name).read_text())
    except Exception:
        # The source artifacts include explicit BEGIN/COMMIT. Recover their
        # aborted transaction before the next assertion; never weaken a gate.
        c.execute("ROLLBACK")
        raise


def expect_error(fn, code, message=None):
    try:
        fn()
    except psycopg.Error as error:
        if error.sqlstate != code or (message and message not in str(error)):
            raise AssertionError(f"Unexpected SQL failure: {error.sqlstate} {error}") from error
        return
    raise AssertionError(f"Expected SQLSTATE {code}")


def role_call(c, role, query, params=()):
    if role not in {"pandora_memory_owner_executor", "pandora_memory_runtime", "authenticated"}:
        raise AssertionError("Test role is not allowlisted")
    # Nested transaction is a savepoint when the caller already owns a
    # transaction. A rejected call must not poison later assertions.
    with c.transaction():
        c.execute("SET LOCAL ROLE " + role)
        cursor = c.execute(query, params)
        result = cursor.fetchone()[0] if cursor.description else None
        c.execute("SET LOCAL ROLE postgres")
        return result


def identity(c, *, active=True, namespace="real_life", project=PROJECT):
    subject = str(uuid.uuid4())
    binding_id = c.execute(f"""INSERT INTO {NATIVE}.memory_owner_review_bindings_v1
      (auth_issuer,auth_subject,memory_user_id,project_id,namespace,allowed_record_types,
       is_active,expires_at,authority_ref,authority_sha256)
      VALUES(%s,%s,%s,%s,%s,ARRAY['fact','outcome'],%s,clock_timestamp()+interval '1 hour',
        'synthetic-owner-authorization:test-only',%s) RETURNING id""",
      (ISSUER, subject, MEMORY_USER, project, namespace, active, "d" * 64)).fetchone()[0]
    return {"issuer": ISSUER, "subject": subject, "binding_id": str(binding_id)}


def candidate(c, *, correction=None, kind="verified_build", project=PROJECT,
              namespace="real_life", user=MEMORY_USER):
    candidate_id, review_id = str(uuid.uuid4()), str(uuid.uuid4())
    intake_key = "synthetic-intake:" + candidate_id
    source_ref = f"pandora-evidence:{project}:{intake_key}"
    observed = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    proof = "documented" if kind == "owner_instruction" else "tested"
    provenance = {"source_type": "user_instruction" if kind == "owner_instruction" else "ci_test",
                  "source_locator": "synthetic:fixture:" + candidate_id, "observed_at": observed,
                  "source_sha": "a" * 40}
    ref_types = ["user_instruction"] if kind == "owner_instruction" else ["build_job", "project_version", "verification_run"]
    refs = [{"type": t, "ref": "synthetic:" + t + ":" + candidate_id, "sha256": "b" * 64} for t in ref_types]
    claim = "Synthetic evidence used only to test an explicit owner decision."
    summary = "Synthetic review summary. No provider evidence or personal content."
    fingerprint = hashlib.sha256((candidate_id + summary).encode()).hexdigest()
    metadata = {"schema_version": 1, "intake_kind": "pandora_evidence_candidate_v1",
                "project_id": project, "project_key": "memory" if project == PROJECT else "other-project",
                "proof_stage": proof, "evidence_kind": kind, "claim": claim, "evidence_refs": refs,
                "provenance": provenance, "idempotency_key": intake_key, "fingerprint": fingerprint,
                "privacy_policy": "metadata_only_v2_fail_closed", "privacy_scan_version": "evidence_privacy_v3",
                "privacy_scan_passed": True, "privacy_scan_scope": "canonicalized_candidate_payload",
                "imported_raw_arguments": False, "imported_raw_results": False, "imported_raw_errors": False,
                **(correction or {})}
    evidence = {"hasEvidence": True, "intakeKind": "pandora_evidence_candidate_v1", "sourceRef": source_ref,
                "proofStage": proof, "evidenceKind": kind, "claim": claim, "evidenceRefs": refs,
                "provenance": provenance, "candidateId": candidate_id}
    source = {"source": "pandora-post-task", "sourceKind": "pandora_evidence", "sourceRef": source_ref,
              "projectId": project, "projectKey": metadata["project_key"], "proofStage": proof,
              "evidenceKind": kind, **(correction or {})}
    audit = {"schemaVersion": 1, "candidateId": candidate_id, "appendOnly": True, "reviewRequired": True,
             "idempotencyKey": intake_key, "fingerprint": fingerprint, **(correction or {})}
    sensitivity = {"classification": "low", "containsSecrets": False, "containsPersonalData": False,
                   "containsRawArguments": False, "containsRawResults": False, "containsRawErrors": False}
    c.execute(f"""INSERT INTO {NATIVE}.memory_capture_candidates
      (id,user_id,namespace,source,source_ref,raw_excerpt,redacted_excerpt,title,summary,
       sensitivity,requires_review,status,metadata)
      VALUES(%s,%s,%s,'pandora-post-task',%s,NULL,%s,'Synthetic test candidate',%s,'low',true,'pending',%s)""",
      (candidate_id, user, namespace, source_ref, summary, summary, Jsonb(metadata)))
    c.execute(f"""INSERT INTO {NATIVE}.memory_review_queue_items
      (id,user_id,namespace,status,candidate_type,normalized_text,evidence_snapshot,sensitivity_snapshot,
       namespace_snapshot,source_metadata,audit_metadata,source_ref,request_hash,fingerprint)
      VALUES(%s,%s,%s,'pending_review','pandora_outcome',%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
      (review_id, user, namespace, summary, Jsonb(evidence), Jsonb(sensitivity),
       Jsonb({"sourceNamespace": namespace, "targetNamespace": namespace, "namespaceMatch": True}),
       Jsonb(source), Jsonb(audit), source_ref, fingerprint, fingerprint))
    return {"candidate_id": candidate_id, "review_item_id": review_id, "fingerprint": fingerprint}


def snapshot(c, ident, item, *, verified=None, project=PROJECT, namespace="real_life"):
    return role_call(c, "pandora_memory_owner_executor", f"""SELECT {NATIVE}.memory_owner_candidate_v1
      (%s,%s,%s,%s,%s,%s,%s)""", (ident["issuer"], ident["subject"], verified or datetime.now(timezone.utc),
      project, namespace, item["candidate_id"], item["review_item_id"]))


def request_for(c, ident, item, *, action="approve", record_type="outcome", key=None):
    snap = snapshot(c, ident, item)
    body = {"project_id": PROJECT, "namespace": "real_life", "candidate_id": item["candidate_id"],
            "review_item_id": item["review_item_id"], "expected_fingerprint": snap["fingerprint"],
            "expected_snapshot_sha256": snap["snapshot_sha256"], "expected_review_version": snap["review_version"],
            "action": action, "idempotency_key": key or "synthetic-review:" + str(uuid.uuid4()),
            "reason": "Explicit synthetic owner review for transaction behavior testing."}
    if action == "approve":
        body.update(record_type=record_type, confidence=0.9)
    return body


def review(c, ident, body, *, verified=None):
    return role_call(c, "pandora_memory_owner_executor", f"SELECT {NATIVE}.memory_owner_review_v1(%s,%s,%s,%s)",
                     (ident["issuer"], ident["subject"], verified or datetime.now(timezone.utc), Jsonb(body)))


def receipt(c, ident, key):
    return role_call(c, "pandora_memory_owner_executor", f"SELECT {NATIVE}.memory_owner_receipt_v1(%s,%s,%s,%s,'real_life',%s)",
                     (ident["issuer"], ident["subject"], datetime.now(timezone.utc), PROJECT, key))


def counts(c):
    return {t: c.execute(f"SELECT count(*) FROM {NATIVE}.{t}").fetchone()[0] for t in TABLES}


def canonical(c, memory_id):
    return c.execute(f"SELECT to_jsonb(m) FROM {NATIVE}.memory_items m WHERE id=%s", (memory_id,)).fetchone()[0]


def correction_of(row):
    return {"correction_of": row["id"], "correction_expected_content_hash": row["content_hash"],
            "correction_expected_version": row["lifecycle_version"]}


def prepare_database():
    with connection(autocommit=True) as c:
        db, user, host, version = c.execute("SELECT current_database(),current_user,inet_server_addr(),current_setting('server_version_num')::int").fetchone()
        if db != "plugin_owner_lifecycle_test" or user != "postgres" or not ipaddress.ip_address(host).is_loopback or not 170000 <= version < 180000:
            raise RuntimeError("Connected database is not the approved disposable PostgreSQL 17 fixture")
        c.execute((FIXTURES / "fixture.sql").read_text())
        c.execute((FIXTURES / "catalog-constraints.sql").read_text())
        script(c, "20261209000100_plugin_owner_lifecycle.preflight.sql")
        script(c, "20261209000100_plugin_owner_lifecycle.sql")
        assert c.execute(f"SELECT count(*) FROM {NATIVE}.memory_owner_review_bindings_v1").fetchone()[0] == 0
        assert c.execute(f"SELECT can_propose,can_approve FROM {NATIVE}.pandora_project_grants WHERE id=%s", (GRANT_ID,)).fetchone() == (False, False)
        SCRIPT_CHECKS.append("Installation is inert: no owner binding, proposal grant or canonical mutation")
        script(c, "20261209000100_plugin_owner_lifecycle.rollback.sql")
        assert c.execute("SELECT to_regclass('pandora_memory_native.memory_owner_review_receipts_v1')").fetchone()[0] is None
        script(c, "20261209000100_plugin_owner_lifecycle.preflight.sql")
        script(c, "20261209000100_plugin_owner_lifecycle.sql")
        SCRIPT_CHECKS.append("Unused installation rolls back and reapplies without canonical/history changes")
        grant_script = "20261209000200_plugin_memory_proposal_grant.sql"
        expect_error(lambda: script(c, grant_script), "42501", "EXPLICIT_AUTHORITY_REQUIRED")
        c.execute("SELECT set_config('pandora.owner_authority_ref','synthetic-test-grant-decision',false),set_config('pandora.owner_authority_sha256',%s,false)", ("e" * 64,))
        c.execute(f"UPDATE {NATIVE}.pandora_project_grants SET can_approve=true WHERE id=%s", (GRANT_ID,))
        expect_error(lambda: script(c, grant_script), "40001", "BASELINE_DRIFT")
        assert c.execute(f"SELECT count(*) FROM {NATIVE}.memory_owner_admin_audits_v1").fetchone()[0] == 0
        c.execute(f"UPDATE {NATIVE}.pandora_project_grants SET can_approve=false WHERE id=%s", (GRANT_ID,))
        script(c, grant_script)
        state = c.execute(f"SELECT to_jsonb(g) FROM {NATIVE}.pandora_project_grants g WHERE id=%s", (GRANT_ID,)).fetchone()[0]
        assert state["can_propose"] and state["can_read"] and not state["can_approve"]
        assert state["allowed_record_types"][-2:] == ["fact", "outcome"] and len(state["allowed_record_types"]) == 16
        script(c, grant_script)
        assert c.execute(f"SELECT to_jsonb(g) FROM {NATIVE}.pandora_project_grants g WHERE id=%s", (GRANT_ID,)).fetchone()[0] == state
        assert c.execute(f"SELECT count(*) FROM {NATIVE}.memory_owner_admin_audits_v1").fetchone()[0] == 1
        c.execute("SELECT set_config('pandora.owner_authority_sha256',%s,false)", ("f" * 64,))
        expect_error(lambda: script(c, grant_script), "23505", "REPLAY_CONFLICT")
        SCRIPT_CHECKS.append("Proposal grant requires explicit authority and exact baseline, is idempotent and never approves")
        print(f"Real PostgreSQL {version}; fixture and unchanged source migrations executed", flush=True)


class OwnerLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.c = connection()
        self.ident = identity(self.c)

    def tearDown(self):
        self.c.rollback()
        self.c.close()

    def test_approve_commits_linked_material_and_preserves_intake_provenance(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        before = counts(self.c)
        result = review(self.c, self.ident, req)
        after = counts(self.c)
        self.assertEqual({t: after[t] - before[t] for t in TABLES}, {t: 1 for t in TABLES})
        row = canonical(self.c, result["memory_item_id"])
        self.assertEqual(row["approved_by"], f"supabase-user:{self.ident['subject']}@{ISSUER}")
        self.assertEqual((row["user_id"], row["project_id"], row["namespace"], row["lifecycle_version"]), (MEMORY_USER, PROJECT, "real_life", 1))
        self.assertEqual(row["metadata"]["reviewItemId"], item["review_item_id"])
        self.assertEqual(row["metadata"]["candidateId"], item["candidate_id"])
        self.assertEqual(row["metadata"]["reviewDecisionId"], result["review_decision_id"])
        review_row = self.c.execute(f"SELECT status,requires_review,persistence_status,persistence_execution_metadata FROM {NATIVE}.memory_review_queue_items WHERE id=%s", (item["review_item_id"],)).fetchone()
        self.assertEqual(review_row[:3], ("approved_for_append", True, "persisted"))
        self.assertEqual(review_row[3]["memoryItemId"], row["id"])
        self.assertEqual(review_row[3]["projectId"], PROJECT)
        self.assertEqual(self.c.execute(f"SELECT status,requires_review FROM {NATIVE}.memory_capture_candidates WHERE id=%s", (item["candidate_id"],)).fetchone(), ("approved", True))
        self.assertEqual(receipt(self.c, self.ident, req["idempotency_key"])["receipt"], result)

    def test_exact_replay_is_one_write_and_changed_replay_conflicts(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        result = review(self.c, self.ident, req)
        before = counts(self.c)
        replay = review(self.c, self.ident, req)
        self.assertTrue(replay["idempotent_replay"])
        self.assertEqual({**replay, "idempotent_replay": False}, result)
        self.assertEqual(counts(self.c), before)
        changed = {**req, "reason": "A different owner review reason must not reuse the key."}
        expect_error(lambda: review(self.c, self.ident, changed), "23505", "IDEMPOTENCY_CONFLICT")
        self.assertEqual(counts(self.c), before)

    def test_lost_response_reconciles_from_a_new_database_connection(self):
        with connection() as c:
            ident = identity(c)
            item = candidate(c)
            req = request_for(c, ident, item)
            committed = review(c, ident, req)
        with connection() as c:
            before = counts(c)
            found = receipt(c, ident, req["idempotency_key"])
            self.assertTrue(found["found"])
            self.assertEqual(found["receipt"], committed)
            self.assertEqual(review(c, ident, req)["receipt_id"], committed["receipt_id"])
            self.assertEqual(counts(c), before)

    def test_missing_wrong_stale_or_revoked_human_identity_denied(self):
        item = candidate(self.c)
        for ident in [{**self.ident, "subject": str(uuid.uuid4())},
                      {**self.ident, "issuer": "https://zzzzzzzzzzzzzzzzzzzz.supabase.co/auth/v1"}]:
            with self.subTest(identity=ident["issuer"]):
                expect_error(lambda: snapshot(self.c, ident, item), "42501", "OWNER_NOT_BOUND")
        for verified in [datetime.now(timezone.utc) - timedelta(minutes=6), datetime.now(timezone.utc) + timedelta(minutes=2)]:
            expect_error(lambda: snapshot(self.c, self.ident, item, verified=verified), "42501", "IDENTITY_REQUIRED")
        self.c.execute(f"UPDATE {NATIVE}.memory_owner_review_bindings_v1 SET revoked_at=now() WHERE id=%s", (self.ident["binding_id"],))
        expect_error(lambda: snapshot(self.c, self.ident, item), "42501", "OWNER_NOT_BOUND")

    def test_scope_is_required_for_snapshot_and_decision(self):
        item = candidate(self.c)
        expect_error(lambda: snapshot(self.c, self.ident, item, project=OTHER_PROJECT), "42501")
        expect_error(lambda: snapshot(self.c, self.ident, item, namespace="au"), "42501")
        other = candidate(self.c, user=str(uuid.uuid4()))
        expect_error(lambda: snapshot(self.c, self.ident, other), "22023", "LINEAGE_INVALID")
        mismatched = candidate(self.c, project=OTHER_PROJECT)
        expect_error(lambda: snapshot(self.c, self.ident, mismatched), "22023", "LINEAGE_INVALID")

    def test_machine_and_authenticated_roles_cannot_review_or_write_canon(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        for role in ["pandora_memory_runtime", "authenticated"]:
            expect_error(lambda role=role: role_call(self.c, role, f"SELECT {NATIVE}.memory_owner_review_v1(%s,%s,now(),%s)", (ISSUER, self.ident["subject"], Jsonb(req))), "42501")
        result = review(self.c, self.ident, req)
        for mutation in [f"UPDATE {NATIVE}.memory_items SET body='changed' WHERE id=%s",
                         f"UPDATE {NATIVE}.memory_items SET id=id WHERE id=%s",
                         f"DELETE FROM {NATIVE}.memory_items WHERE id=%s"]:
            expect_error(lambda mutation=mutation: role_call(self.c, "pandora_memory_runtime", mutation, (result["memory_item_id"],)), "42501")
        expect_error(lambda: role_call(self.c, "pandora_memory_owner_executor", f"SELECT count(*) FROM {NATIVE}.memory_items"), "42501")
        self.assertFalse(self.c.execute("SELECT pg_has_role('pandora_memory_runtime','pandora_memory_owner_executor','MEMBER')").fetchone()[0])

    def test_hash_version_and_fingerprint_prevent_stale_review(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        before = counts(self.c)
        for field, value in [("expected_snapshot_sha256", "0" * 64), ("expected_fingerprint", "0" * 64), ("expected_review_version", 1)]:
            expect_error(lambda field=field, value=value: review(self.c, self.ident, {**req, field: value}), "40001", "STALE_REVIEW")
        # Even a privileged corruption that leaves the original fingerprint in
        # place changes the owner's database-computed snapshot and fails CAS.
        self.c.execute(f"UPDATE {NATIVE}.memory_capture_candidates SET title='Changed after owner read' WHERE id=%s", (item["candidate_id"],))
        expect_error(lambda: review(self.c, self.ident, req), "40001", "STALE_REVIEW")
        self.assertEqual(counts(self.c), before)

    def test_request_shape_is_strict_and_policy_is_not_inferred(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        for changed in [{**req, "approve_as_machine": True}, {**req, "record_type": "policy"},
                        {**req, "confidence": 2}, {**req, "confidence": None},
                        {**req, "expected_review_version": "0"}, {**req, "namespace": None},
                        {**req, "reason": "short"}, {**req, "idempotency_key": "short"}]:
            with self.subTest(change=changed):
                expect_error(lambda changed=changed: review(self.c, self.ident, changed), "42501" if changed["namespace"] is None else "22023")

    def test_review_version_types_and_integer_range_fail_closed_without_writes(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        before_counts = counts(self.c)
        before_snapshot = snapshot(self.c, self.ident, item)
        # Exercise the SQL boundary directly, without relying on JavaScript
        # integer validation. Text casts must neither round a fractional
        # number nor accept a numeric string as the reviewed integer version.
        invalid_versions = [None, True, False, "0", "0.0", "0e0", " 0 ",
                            "NaN", "Infinity", [], {}, 0.0, 0.1, -0.1,
                            1.5, -1, 2147483648, -2147483649, 10 ** 100]
        for value in invalid_versions:
            with self.subTest(version=value):
                expect_error(lambda value=value: review(self.c, self.ident,
                             {**req, "expected_review_version": value}),
                             "22023", "REQUEST_INVALID")
                self.assertEqual(counts(self.c), before_counts)
                self.assertEqual(snapshot(self.c, self.ident, item), before_snapshot)
        missing = {key: value for key, value in req.items() if key != "expected_review_version"}
        expect_error(lambda: review(self.c, self.ident, missing), "22023", "REQUEST_INVALID")
        self.assertEqual(counts(self.c), before_counts)
        self.assertEqual(snapshot(self.c, self.ident, item), before_snapshot)

    def test_review_version_exponent_normalization_preserves_exact_cas(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        before_counts = counts(self.c)
        before_snapshot = snapshot(self.c, self.ident, item)

        def raw_version(literal):
            # Preserve the exact JSON number spelling through PostgreSQL's
            # JSONB parser; a Python float serializer would normalize it first.
            encoded = json.dumps({**req, "expected_review_version": "__version_literal__"})
            encoded = encoded.replace('"__version_literal__"', literal)
            return role_call(self.c, "pandora_memory_owner_executor",
                             f"SELECT {NATIVE}.memory_owner_review_v1(%s,%s,%s,%s::jsonb)",
                             (self.ident["issuer"], self.ident["subject"],
                              datetime.now(timezone.utc), encoded))

        for literal, code in [("1e-1", "22023"), ("1e40", "22023"),
                              ("1e10000", "22023"), ("1e0", "40001"),
                              ("2e0", "40001"), ("2147483647", "40001")]:
            with self.subTest(json_number=literal):
                expect_error(lambda literal=literal: raw_version(literal), code,
                             "REQUEST_INVALID" if code == "22023" else "STALE_REVIEW")
                self.assertEqual(counts(self.c), before_counts)
                self.assertEqual(snapshot(self.c, self.ident, item), before_snapshot)
        # Equivalent integer encodings are valid JSON numbers, but still
        # undergo the same locked version/hash/fingerprint comparison. Each
        # authorized test approval is rolled back before the next encoding.
        for literal in ["0e0", "0e1", "-0"]:
            with self.subTest(json_number=literal):
                with self.c.transaction(force_rollback=True):
                    result = raw_version(literal)
                    self.assertEqual(result["review_version"], 1)
                    self.assertEqual(counts(self.c)["memory_items"], before_counts["memory_items"] + 1)
                self.assertEqual(counts(self.c), before_counts)
                self.assertEqual(snapshot(self.c, self.ident, item), before_snapshot)

    def test_lineage_and_privacy_snapshot_corruption_fails_closed(self):
        for expression in ["raw_excerpt='synthetic raw argument'", "sensitivity='high'", "requires_review=false",
                           "metadata=jsonb_set(metadata,'{privacy_scan_passed}','false')",
                           "metadata=jsonb_set(metadata,'{project_key}','\"other-project\"')"]:
            item = candidate(self.c)
            self.c.execute(f"UPDATE {NATIVE}.memory_capture_candidates SET {expression} WHERE id=%s", (item["candidate_id"],))
            expect_error(lambda: snapshot(self.c, self.ident, item), "22023", "LINEAGE_INVALID")
        item = candidate(self.c)
        self.c.execute(f"UPDATE {NATIVE}.memory_review_queue_items SET evidence_snapshot=jsonb_set(evidence_snapshot,'{{claim}}','\"A different claim\"') WHERE id=%s", (item["review_item_id"],))
        expect_error(lambda: snapshot(self.c, self.ident, item), "22023", "LINEAGE_INVALID")

    def test_separate_owner_class_and_current_proposal_grant_required(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        self.c.execute(f"UPDATE {NATIVE}.memory_owner_review_bindings_v1 SET allowed_record_types=ARRAY['fact'] WHERE id=%s", (self.ident["binding_id"],))
        expect_error(lambda: review(self.c, self.ident, req), "42501", "CLASS_DENIED")
        self.c.execute(f"UPDATE {NATIVE}.memory_owner_review_bindings_v1 SET allowed_record_types=ARRAY['fact','outcome'] WHERE id=%s", (self.ident["binding_id"],))
        self.c.execute(f"UPDATE {NATIVE}.pandora_project_grants SET can_propose=false WHERE id=%s", (GRANT_ID,))
        expect_error(lambda: review(self.c, self.ident, req), "42501", "PROPOSER_DENIED")
        self.c.execute(f"UPDATE {NATIVE}.pandora_project_grants SET can_propose=true,can_approve=true WHERE id=%s", (GRANT_ID,))
        expect_error(lambda: review(self.c, self.ident, req), "42501", "PROPOSER_DENIED")

    def test_owner_instruction_becomes_an_attributed_fact_only(self):
        item = candidate(self.c, kind="owner_instruction")
        req = request_for(self.c, self.ident, item)
        expect_error(lambda: review(self.c, self.ident, req), "22023", "AUTHORITY_INVALID")
        req["record_type"] = "fact"
        result = review(self.c, self.ident, req)
        row = canonical(self.c, result["memory_item_id"])
        self.assertEqual((row["record_type"], row["authority_kind"], row["provenance"]["semanticSource"]), ("fact", "owner_statement", "owner_decision"))

    def test_promotion_revalidates_evidence_reference_shapes_and_claimed_proof(self):
        def replace(item, old_key, new_key, value):
            self.c.execute(f"UPDATE {NATIVE}.memory_capture_candidates SET metadata=jsonb_set(metadata,%s,%s) WHERE id=%s",
                           ([old_key], Jsonb(value), item["candidate_id"]))
            self.c.execute(f"UPDATE {NATIVE}.memory_review_queue_items SET evidence_snapshot=jsonb_set(evidence_snapshot,%s,%s) WHERE id=%s",
                           ([new_key], Jsonb(value), item["review_item_id"]))
            if old_key in {"proof_stage", "evidence_kind"}:
                self.c.execute(f"UPDATE {NATIVE}.memory_review_queue_items SET source_metadata=jsonb_set(source_metadata,%s,%s) WHERE id=%s",
                               ([new_key], Jsonb(value), item["review_item_id"]))
        for refs in [[{"type": "build_job", "ref": "synthetic:one", "sha256": "b" * 64}],
                     [{"type": t, "ref": "synthetic:without-digest"} for t in ["build_job", "project_version", "verification_run"]],
                     [{"type": t, "ref": "synthetic:bad-digest", "sha256": "bad"} for t in ["build_job", "project_version", "verification_run"]]]:
            item = candidate(self.c)
            replace(item, "evidence_refs", "evidenceRefs", refs)
            req = request_for(self.c, self.ident, item)
            expect_error(lambda: review(self.c, self.ident, req), "22023", "EVIDENCE_INVALID")
        item = candidate(self.c)
        replace(item, "evidence_kind", "evidenceKind", "verified_publish")
        replace(item, "evidence_refs", "evidenceRefs", [{"type": t, "ref": "synthetic:publish", "sha256": "b" * 64} for t in ["project_version", "production_deployment", "verification_run"]])
        req = request_for(self.c, self.ident, item)
        expect_error(lambda: review(self.c, self.ident, req), "22023", "AUTHORITY_INVALID")

    def test_reject_writes_decision_audit_receipt_but_no_canon(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item, action="reject")
        before = counts(self.c)
        result = review(self.c, self.ident, req)
        after = counts(self.c)
        self.assertFalse(result["canonical_memory_written"])
        self.assertIsNone(result["memory_item_id"])
        self.assertEqual({t: after[t] - before[t] for t in TABLES},
                         {t: int(t in {"memory_review_queue_decisions", "pandora_approval_audits", "memory_owner_review_receipts_v1"}) for t in TABLES})
        self.assertEqual(self.c.execute(f"SELECT status,requires_review FROM {NATIVE}.memory_review_queue_items WHERE id=%s", (item["review_item_id"],)).fetchone(), ("rejected", True))
        closed = request_for(self.c, self.ident, item)
        expect_error(lambda: review(self.c, self.ident, closed), "55000", "REVIEW_CLOSED")

    def test_clarification_retains_history_and_requires_new_snapshot_version(self):
        item = candidate(self.c)
        first = request_for(self.c, self.ident, item, action="needs_clarification")
        response = review(self.c, self.ident, first)
        self.assertEqual(response["review_version"], 1)
        second = request_for(self.c, self.ident, item)
        self.assertEqual(second["expected_review_version"], 1)
        self.assertNotEqual(second["expected_snapshot_sha256"], first["expected_snapshot_sha256"])
        reviewed = review(self.c, self.ident, second)
        self.assertEqual(reviewed["review_version"], 2)
        self.assertEqual(review(self.c, self.ident, first)["status"], "needs_clarification")
        self.assertEqual(self.c.execute(f"SELECT count(*) FROM {NATIVE}.memory_review_queue_decisions WHERE review_item_id=%s", (item["review_item_id"],)).fetchone()[0], 2)

    def test_correction_appends_new_record_and_preserves_exact_predecessor(self):
        base = candidate(self.c)
        base_result = review(self.c, self.ident, request_for(self.c, self.ident, base))
        old = canonical(self.c, base_result["memory_item_id"])
        correction = candidate(self.c, correction=correction_of(old))
        result = review(self.c, self.ident, request_for(self.c, self.ident, correction))
        predecessor = canonical(self.c, old["id"])
        replacement = canonical(self.c, result["memory_item_id"])
        for field in old:
            if field not in {"superseded_by", "superseded_at", "supersession_reason", "updated_at", "lifecycle_version"}:
                self.assertEqual(predecessor[field], old[field], field)
        self.assertEqual((predecessor["superseded_by"], predecessor["lifecycle_version"]), (replacement["id"], 2))
        self.assertEqual(replacement["correction_of"], old["id"])
        self.assertEqual(replacement["lifecycle_version"], 1)
        self.assertEqual(self.c.execute(f"SELECT count(*) FROM {NATIVE}.pandora_memory_record_versions WHERE memory_item_id=%s", (old["id"],)).fetchone()[0], 2)
        self.assertEqual(self.c.execute(f"SELECT count(*) FROM {NATIVE}.pandora_approval_audits WHERE memory_item_id=%s AND action='supersede'", (old["id"],)).fetchone()[0], 1)

    def test_correction_rechecks_hash_version_scope_and_current_flags(self):
        base = candidate(self.c)
        old = canonical(self.c, review(self.c, self.ident, request_for(self.c, self.ident, base))["memory_item_id"])
        for delta in [{"correction_expected_content_hash": "0" * 64}, {"correction_expected_version": 99}, {"correction_of": str(uuid.uuid4())}]:
            item = candidate(self.c, correction={**correction_of(old), **delta})
            req = request_for(self.c, self.ident, item)
            before = counts(self.c)
            expect_error(lambda: review(self.c, self.ident, req), "40001", "CORRECTION_STALE_OR_DENIED")
            self.assertEqual(counts(self.c), before)
        for mutation, restore in [("revoked_at=now()", "revoked_at=NULL"),
                                  ("superseded_by=gen_random_uuid()", "superseded_by=NULL"),
                                  (f"project_id='{OTHER_PROJECT}'::uuid", f"project_id='{PROJECT}'::uuid"),
                                  ("namespace='au'", "namespace='real_life'"),
                                  ("approved_by='   '", "approved_by='synthetic-restored-owner'")]:
            item = candidate(self.c, correction=correction_of(old))
            req = request_for(self.c, self.ident, item)
            self.c.execute(f"UPDATE {NATIVE}.memory_items SET {mutation} WHERE id=%s", (old["id"],))
            expect_error(lambda: review(self.c, self.ident, req), "40001", "CORRECTION_STALE_OR_DENIED")
            self.c.execute(f"UPDATE {NATIVE}.memory_items SET {restore} WHERE id=%s", (old["id"],))

    def test_correction_tuple_must_match_candidate_review_and_audit(self):
        item = candidate(self.c, correction={"correction_of": str(uuid.uuid4()), "correction_expected_content_hash": "a" * 64, "correction_expected_version": 1})
        self.c.execute(f"UPDATE {NATIVE}.memory_review_queue_items SET audit_metadata=audit_metadata-'correction_of' WHERE id=%s", (item["review_item_id"],))
        expect_error(lambda: snapshot(self.c, self.ident, item), "22023", "CORRECTION_LINEAGE_INVALID")

    def test_correction_cannot_supersede_a_class_outside_the_human_binding(self):
        base = candidate(self.c)
        base_result = review(self.c, self.ident, request_for(self.c, self.ident, base))
        # Legacy architecture is still in the workload's read grant. It is not
        # in this explicitly fact/outcome-only human review authorization.
        self.c.execute(f"UPDATE {NATIVE}.memory_items SET record_type='architecture' WHERE id=%s", (base_result["memory_item_id"],))
        old = canonical(self.c, base_result["memory_item_id"])
        item = candidate(self.c, correction=correction_of(old))
        req = request_for(self.c, self.ident, item)
        before = counts(self.c)
        expect_error(lambda: review(self.c, self.ident, req), "40001", "CORRECTION_STALE_OR_DENIED")
        self.assertEqual(counts(self.c), before)
        self.assertEqual(canonical(self.c, old["id"]), old)
        self.assertEqual(self.c.execute(f"SELECT status,lifecycle_version,persisted_at FROM {NATIVE}.memory_review_queue_items WHERE id=%s", (item["review_item_id"],)).fetchone(), ("pending_review", 0, None))
        self.assertEqual(self.c.execute(f"SELECT status FROM {NATIVE}.memory_capture_candidates WHERE id=%s", (item["candidate_id"],)).fetchone()[0], "pending")

    def test_audit_insert_failure_rolls_back_canon_sources_history_and_queue(self):
        item = candidate(self.c)
        req = request_for(self.c, self.ident, item)
        before = counts(self.c)
        self.c.execute(f"CREATE FUNCTION {NATIVE}.synthetic_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE'; END $$")
        self.c.execute(f"CREATE TRIGGER synthetic_fail_audit BEFORE INSERT ON {NATIVE}.pandora_approval_audits FOR EACH ROW EXECUTE FUNCTION {NATIVE}.synthetic_fail_audit()")
        expect_error(lambda: review(self.c, self.ident, req), "P0001", "SYNTHETIC_AUDIT_FAILURE")
        self.assertEqual(counts(self.c), before)
        self.assertEqual(self.c.execute(f"SELECT status,lifecycle_version,persisted_at FROM {NATIVE}.memory_review_queue_items WHERE id=%s", (item["review_item_id"],)).fetchone(), ("pending_review", 0, None))

    def test_receipts_decisions_and_history_cannot_be_rewritten_or_truncated(self):
        item = candidate(self.c)
        review(self.c, self.ident, request_for(self.c, self.ident, item))
        for table in ["memory_owner_review_receipts_v1", "memory_review_queue_decisions", "pandora_memory_record_versions", "pandora_approval_audits", "memory_patches", "memory_owner_admin_audits_v1"]:
            for mutation in [f"UPDATE {NATIVE}.{table} SET id=id", f"DELETE FROM {NATIVE}.{table}", f"TRUNCATE {NATIVE}.{table}"]:
                def change(mutation=mutation):
                    with self.c.transaction():
                        self.c.execute(mutation)
                expect_error(change, "55000", "HISTORY_IMMUTABLE")

    def durable_fixture(self, *, correction_target=False):
        with connection() as c:
            ident = identity(c)
            item = candidate(c)
            if correction_target:
                base = canonical(c, review(c, ident, request_for(c, ident, item))["memory_item_id"])
                first, second = candidate(c, correction=correction_of(base)), candidate(c, correction=correction_of(base))
                return ident, [request_for(c, ident, first), request_for(c, ident, second)], base
            return ident, [request_for(c, ident, item)], None

    def race(self, ident, requests):
        barrier = threading.Barrier(2)
        def contender(body):
            with connection() as c:
                barrier.wait(timeout=3)
                try:
                    return ("ok", review(c, ident, body))
                except psycopg.Error as error:
                    return (error.sqlstate, str(error))
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(contender, req) for req in requests]
            return [future.result(timeout=12) for future in futures]

    def test_concurrent_exact_retries_share_one_durable_receipt(self):
        ident, requests, _ = self.durable_fixture()
        results = self.race(ident, [requests[0], requests[0]])
        self.assertEqual([r[0] for r in results], ["ok", "ok"])
        self.assertEqual(results[0][1]["receipt_id"], results[1][1]["receipt_id"])
        self.assertEqual(sorted(r[1]["idempotent_replay"] for r in results), [False, True])

    def test_concurrent_distinct_approvals_of_one_candidate_have_one_winner(self):
        ident, requests, _ = self.durable_fixture()
        second = {**requests[0], "idempotency_key": "synthetic-concurrent:" + str(uuid.uuid4())}
        results = self.race(ident, [requests[0], second])
        self.assertEqual(sorted(r[0] for r in results), ["40001", "ok"])
        with connection() as c:
            self.assertEqual(c.execute(f"SELECT count(*) FROM {NATIVE}.memory_owner_review_receipts_v1 WHERE review_item_id=%s", (requests[0]["review_item_id"],)).fetchone()[0], 1)

    def test_concurrent_corrections_have_one_successor_and_no_orphan(self):
        ident, requests, old = self.durable_fixture(correction_target=True)
        results = self.race(ident, requests)
        self.assertEqual(sorted(r[0] for r in results), ["40001", "ok"])
        with connection() as c:
            rows = c.execute(f"SELECT id FROM {NATIVE}.memory_items WHERE correction_of=%s", (old["id"],)).fetchall()
            self.assertEqual(len(rows), 1)
            self.assertEqual(canonical(c, old["id"])["superseded_by"], str(rows[0][0]))
            self.assertEqual(canonical(c, old["id"])["lifecycle_version"], 2)

    def test_grant_revocation_waits_for_review_then_denies_new_decisions(self):
        ident, requests, _ = self.durable_fixture()
        first = connection()
        started = threading.Event()
        blocker_pid = []
        def revoke():
            with connection() as c:
                blocker_pid.append(c.info.backend_pid)
                started.set()
                c.execute(f"UPDATE {NATIVE}.pandora_project_grants SET can_propose=false WHERE id=%s", (GRANT_ID,))
        try:
            first.execute("SELECT 1")  # Own the transaction before entering the nested RPC savepoint.
            committed = review(first, ident, requests[0])
            with ThreadPoolExecutor(max_workers=1) as pool:
                future = pool.submit(revoke)
                self.assertTrue(started.wait(2))
                with connection(autocommit=True) as observer:
                    deadline = time.monotonic() + 2
                    waiting = False
                    while time.monotonic() < deadline:
                        row = observer.execute("SELECT wait_event_type='Lock' FROM pg_stat_activity WHERE pid=%s", (blocker_pid[0],)).fetchone()
                        waiting = bool(row and row[0])
                        if waiting:
                            break
                        time.sleep(0.02)
                    self.assertTrue(waiting, "Grant revocation must wait on the review's shared grant lock")
                first.commit()
                future.result(timeout=4)
            with connection() as c:
                self.assertEqual(receipt(c, ident, requests[0]["idempotency_key"])["receipt"]["receipt_id"], committed["receipt_id"])
                # An existing receipt remains reconcilable; a different new
                # review cannot enter after the proposal permission is revoked.
                item = candidate(c)
                req = request_for(c, ident, item)
                expect_error(lambda: review(c, ident, req), "42501", "PROPOSER_DENIED")
        finally:
            first.rollback()
            first.close()
            with connection() as c:
                c.execute(f"UPDATE {NATIVE}.pandora_project_grants SET can_propose=true WHERE id=%s", (GRANT_ID,))


def final_rollback_checks():
    with connection(autocommit=True) as c:
        before = counts(c)
        expect_error(lambda: script(c, "20261209000100_plugin_owner_lifecycle.rollback.sql"), "P0001", "ROLLBACK_REQUIRES_UNUSED_INSTALLATION")
        assert counts(c) == before
        # The grant test's immutable audit binds updated_at. Concurrency toggles
        # only the boolean and restores it; the reviewed after-state still fits.
        c.execute("SELECT set_config('pandora.owner_authority_ref','synthetic-test-grant-rollback',false),set_config('pandora.owner_authority_sha256',%s,false)", ("c" * 64,))
        script(c, "20261209000200_plugin_memory_proposal_grant.rollback.sql")
        state = c.execute(f"SELECT can_propose,can_approve,cardinality(allowed_record_types) FROM {NATIVE}.pandora_project_grants WHERE id=%s", (GRANT_ID,)).fetchone()
        assert state == (False, False, 14)
        assert counts(c) == before
        assert c.execute(f"SELECT count(*) FROM {NATIVE}.memory_owner_admin_audits_v1").fetchone()[0] == 2
        SCRIPT_CHECKS.append("Used lifecycle cannot be dropped; separate grant rollback preserves all canonical/history receipts")


def main():
    global DSN
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dsn", required=True)
    args = parser.parse_args()
    DSN = checked_dsn(args.dsn)
    prepare_database()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(OwnerLifecycleTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if not result.wasSuccessful():
        raise SystemExit(1)
    final_rollback_checks()
    for name in SCRIPT_CHECKS:
        print("PASS:", name, flush=True)
    print(f"PASS: {result.testsRun} real PostgreSQL lifecycle tests and {len(SCRIPT_CHECKS)} installation/grant checks", flush=True)


if __name__ == "__main__":
    main()
