#!/usr/bin/env python3
"""Run actual inspection SELECTs under the restricted role in a disposable PG DB.

Requires psycopg 3 and MEMORY_NATIVE_READ_TEST_DSN pointing to an EMPTY database
named plugin_owner_lifecycle_test on 127.0.0.1. Every fixture change rolls back.
Uses the existing lifecycle fixture, including real namespace enums and RLS.
"""
from __future__ import annotations

import json
import ipaddress
import os
from pathlib import Path
import subprocess

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
EXTRACTOR = ROOT / "tests/memory-plugin-native-queries.mjs"


def main() -> None:
    dsn = os.environ.get("MEMORY_NATIVE_READ_TEST_DSN", "")
    config = conninfo_to_dict(dsn)
    if (config.get("host") != "127.0.0.1" or config.get("dbname") != "plugin_owner_lifecycle_test"
            or config.get("user") != "postgres" or config.get("service")
            or (config.get("hostaddr") and config["hostaddr"] != "127.0.0.1")):
        raise RuntimeError("A loopback-only disposable inspection database is required")
    config["connect_timeout"] = "5"
    config["options"] = "-c statement_timeout=10000 -c lock_timeout=3000 -c timezone=UTC"
    dsn = make_conninfo(**config)
    queries = json.loads(subprocess.check_output(["node", str(EXTRACTOR)], cwd=ROOT, text=True))
    passed = 0

    def check(value: bool, label: str) -> None:
        nonlocal passed
        if not value:
            raise AssertionError(label)
        passed += 1

    def sanitize(kind: str, rows: list[dict], reject: bool = False):
        process = subprocess.run(
            ["node", str(EXTRACTOR), "sanitize"],
            cwd=ROOT,
            input=json.dumps({"kind": kind, "rows": rows}, default=str),
            text=True,
            capture_output=True,
        )
        if reject:
            check(process.returncode != 0 and "_READ_INVALID" in process.stderr, "invalid row rejected by real sanitizer")
            return None
        if process.returncode:
            raise AssertionError(process.stderr)
        return json.loads(process.stdout)

    connection = psycopg.connect(dsn, row_factory=dict_row)
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database() AS db,current_user AS actor,inet_server_addr() AS host,current_setting('server_version_num')::integer AS version")
            identity = cursor.fetchone()
            if (identity["db"] != "plugin_owner_lifecycle_test" or identity["actor"] != "postgres"
                    or not ipaddress.ip_address(identity["host"]).is_loopback
                    or not 170000 <= identity["version"] < 180000):
                raise RuntimeError("Connected database is not the disposable PostgreSQL17 fixture")
            cursor.execute((ROOT / "tests/plugin-owner-lifecycle/fixture.sql").read_text(), prepare=False)
            principal = queries["candidate"]["input"]["principal"]
            project_id = queries["candidate"]["input"]["projectId"]
            candidate_id = queries["candidate"]["input"]["candidateId"]
            item_id = queries["record"]["input"]["recordId"]
            review_id = "11c142db-34d5-4dd0-b806-c2684503d183"
            decision_id = "14d4c717-a085-498c-b7b2-f55cb50e867a"
            fingerprint = "a" * 64
            source_ref = f"pandora-evidence:{project_id}:owner-instruction-native-fixture"
            now = "2026-12-09T09:00:00Z"
            for column in ("issuer", "audience", "subject", "owner_id", "project_id", "project_name"):
                cursor.execute(sql.SQL("ALTER TABLE pandora_memory_native.pandora_service_principals ADD COLUMN {} text").format(sql.Identifier(column)))
                cursor.execute(sql.SQL("UPDATE pandora_memory_native.pandora_service_principals SET {}=%s").format(sql.Identifier(column)), (principal[column],))
            cursor.execute("UPDATE pandora_memory_native.pandora_project_grants SET can_propose=true,allowed_record_types=ARRAY['fact','architecture']")

            def insert(table: str, row: dict) -> None:
                cursor.execute(
                    sql.SQL("INSERT INTO pandora_memory_native.{} ({}) VALUES ({})").format(
                        sql.Identifier(table),
                        sql.SQL(",").join(map(sql.Identifier, row)),
                        sql.SQL(",").join(sql.Placeholder() for _ in row),
                    ),
                    [Jsonb(value) if isinstance(value, dict) else value for value in row.values()],
                )

            insert("memory_capture_candidates", {
                "id": candidate_id, "user_id": principal["memory_user_id"], "namespace": "real_life",
                "source": "pandora-post-task", "source_ref": source_ref, "raw_excerpt": None,
                "title": "Native receipt fixture", "summary": "Synthetic owner instruction.",
                "status": "pending", "requires_review": True, "sensitivity": "low",
                "should_capture": True, "stale_status": "active",
                "metadata": {"project_id": project_id, "project_key": "memory", "proof_stage": "documented",
                             "evidence_kind": "owner_instruction", "intake_kind": "pandora_evidence_candidate_v1",
                             "idempotency_key": "owner-instruction-native-fixture", "fingerprint": fingerprint,
                             "privacy_scan_passed": True},
            })
            insert("memory_review_queue_items", {
                "id": review_id, "user_id": principal["memory_user_id"], "namespace": "real_life",
                "status": "pending_review", "candidate_type": "pandora_outcome",
                "normalized_text": "Synthetic owner instruction.", "evidence_snapshot": {},
                "sensitivity_snapshot": {}, "namespace_snapshot": {},
                "source_metadata": {"projectId": project_id, "projectKey": "memory"},
                "audit_metadata": {"candidateId": candidate_id}, "source_ref": source_ref,
                "fingerprint": fingerprint, "request_hash": fingerprint,
            })
            insert("memory_items", {
                "id": item_id, "user_id": principal["memory_user_id"], "namespace": "real_life",
                "memory_type": "observation", "record_type": "fact", "title": "Native canonical fixture",
                "body": "Synthetic approved record.", "strength": "medium", "confidence": 1,
                "canon_status": "hard_canon", "source_summary": source_ref,
                "metadata": {"reviewItemId": review_id, "candidateId": candidate_id, "reviewDecisionId": decision_id},
                "is_active": True, "created_at": now, "updated_at": now, "project_id": project_id,
                "content_hash": fingerprint, "ingestion_version": 1, "approved_by": "fixture-owner",
                "approved_at": now, "provenance": {"sourceType": "user_instruction", "sourceLocator": "fixture:instruction"},
            })

            def read(kind: str, values=None) -> list[dict]:
                cursor.execute("SET LOCAL ROLE pandora_memory_runtime")
                try:
                    cursor.execute(queries[kind]["sql"], queries[kind]["values"] if values is None else values)
                    return cursor.fetchall()
                finally:
                    cursor.execute("RESET ROLE")

            first = sanitize("candidate", read("candidate"))
            replay = sanitize("candidate", read("candidate"))
            check(first == replay and first["candidate_id"] == candidate_id, "stable exact receipt replay")
            check(first["status"] == "pending_review" and first["canonical_memory_written"] is False, "pending remains noncanonical")
            before_migration = sanitize("record", read("record"))
            check(before_migration["correction_ready"] is False and before_migration["lifecycle_version"] is None, "missing lifecycle column fails closed without SQL failure")
            cursor.execute("ALTER TABLE pandora_memory_native.memory_items ADD COLUMN lifecycle_version bigint NOT NULL DEFAULT 1")
            current = sanitize("record", read("record"))
            check(current["lifecycle_version"] == 1 and current["correction_ready"] is True, "current record exposes exact hash/version")
            target = read("correction")
            check(len(target) == 1 and str(target[0]["id"]) == item_id, "actual evidence correction target SQL locks the current authorized enum/text scope")
            wrong_hash = list(queries["correction"]["values"])
            wrong_hash[-2] = "b" * 64
            check(read("correction", wrong_hash) == [], "correction probe rejects a stale expected content hash")
            wrong_version = list(queries["correction"]["values"])
            wrong_version[-1] = 2
            check(read("correction", wrong_version) == [], "correction probe rejects a stale expected version")

            cursor.execute("UPDATE pandora_memory_native.pandora_project_grants SET can_propose=false")
            check(read("candidate") == [], "read-only grant cannot inspect pending candidates")
            check(read("correction") == [], "read-only grant cannot probe a correction target")
            check(sanitize("record", read("record"))["correction_ready"] is False, "read-only grant retains canonical read but not correction readiness")
            cursor.execute("UPDATE pandora_memory_native.pandora_project_grants SET can_propose=true")
            cursor.execute("UPDATE pandora_memory_native.pandora_service_principals SET scopes=ARRAY['memory:read']")
            check(sanitize("record", read("record"))["correction_ready"] is False, "database write-scope revocation is reflected in readiness")
            cursor.execute("UPDATE pandora_memory_native.pandora_service_principals SET scopes=ARRAY['memory:read','memory:write']")
            cursor.execute("UPDATE pandora_memory_native.pandora_project_grants SET revoked_at=now()")
            check(read("candidate") == [] and read("record") == [], "revoked project grant denies both exact reads")
            check(read("correction") == [], "revoked project grant denies correction target locking")
            cursor.execute("UPDATE pandora_memory_native.pandora_project_grants SET revoked_at=NULL")
            cursor.execute("UPDATE pandora_memory_native.pandora_service_principals SET issuer='https://oidc.vercel.com/foreign'")
            check(read("candidate") == [] and read("record") == [], "changed workload identity denies both exact reads")
            cursor.execute("UPDATE pandora_memory_native.pandora_service_principals SET issuer=%s", (principal["issuer"],))
            cursor.execute("UPDATE pandora_memory_native.memory_review_queue_items SET source_metadata=jsonb_set(source_metadata,'{projectId}',to_jsonb(%s::text))", ("33333333-3333-4333-8333-333333333333",))
            sanitize("candidate", read("candidate"), reject=True)
            cursor.execute("UPDATE pandora_memory_native.memory_review_queue_items SET source_metadata=jsonb_set(source_metadata,'{projectId}',to_jsonb(%s::text))", (project_id,))
            cursor.execute("UPDATE pandora_memory_native.memory_review_queue_items SET status='rejected'")
            check(sanitize("candidate", read("candidate"))["status"] == "rejected", "rejected proposal remains exactly inspectable")
            cursor.execute("UPDATE pandora_memory_native.memory_review_queue_items SET status='blocked_sensitive'")
            blocked = sanitize("candidate", read("candidate"))
            check(blocked["summary"] is None and blocked["content_visible"] is False, "blocked content is redacted")
            cursor.execute("UPDATE pandora_memory_native.memory_review_queue_items SET status='approved_for_append',persistence_status='persisted',persisted_at=now(),persistence_execution_metadata=%s", (Jsonb({"memoryItemId": item_id, "projectId": project_id}),))
            linked = sanitize("candidate", read("candidate"))
            check(linked["persisted_memory_item_id"] == item_id and linked["canonical_eligible"] is True, "persisted receipt verifies native enum/text and source lineage")
            cursor.execute("UPDATE pandora_memory_native.memory_items SET revoked_at=now(),canon_status='retconned',is_active=false")
            revoked = sanitize("candidate", read("candidate"))
            check(revoked["canonical_state"] == "revoked" and revoked["canonical_memory_written"] is True and revoked["canonical_eligible"] is False, "receipt distinguishes historical write from revoked eligibility")
            check(read("record") == [], "current record inspection excludes revoked records")
            check(read("correction") == [], "correction probe excludes revoked records")
            cursor.execute("UPDATE pandora_memory_native.memory_items SET revoked_at=NULL,canon_status='hard_canon',is_active=true")
            cursor.execute("UPDATE pandora_memory_native.pandora_project_grants SET allowed_record_types=ARRAY['architecture']")
            check(read("record") == [], "record type grant remains enforced")
            check(read("correction") == [], "correction target type grant remains enforced")
            check(sanitize("candidate", read("candidate"))["canonical_eligible"] is False, "receipt does not upgrade record type eligibility")
            cursor.execute("SELECT count(*) AS n FROM pandora_memory_native.memory_capture_candidates")
            check(cursor.fetchone()["n"] == 1, "inspection/replay creates no candidates")
            cursor.execute("SELECT count(*) AS n FROM pandora_memory_native.memory_review_queue_items")
            check(cursor.fetchone()["n"] == 1, "inspection/replay creates no review items")
            print(f"PASS: {passed} real PostgreSQL native inspection checks; restricted role, actual source SELECTs, all synthetic state rolled back.")
    finally:
        connection.rollback()
        connection.close()


if __name__ == "__main__":
    main()
