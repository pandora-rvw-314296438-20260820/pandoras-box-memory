#!/usr/bin/env python3
"""Run after the owner lifecycle harness in its disposable PostgreSQL17 database."""
from __future__ import annotations

import argparse
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import subprocess

from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dsn", required=True)
    arguments = parser.parse_args()
    spec = importlib.util.spec_from_file_location("owner_lifecycle_fixture", ROOT / "scripts/test_plugin_owner_lifecycle.py")
    lifecycle = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(lifecycle)
    lifecycle.DSN = lifecycle.checked_dsn(arguments.dsn)
    # Synthetic binding issued by the same fixed authority the transport accepts.
    lifecycle.ISSUER = "https://ezevdupejriywcwqaskl.supabase.co/auth/v1"
    principal = {
        "issuer": "https://oidc.vercel.com/fixture", "audience": "https://vercel.com/fixture",
        "subject": "owner:fixture:project:mcpmaster:environment:production",
        "owner_id": "team_fixture", "project_id": "prj_fixture", "project_name": "mcpmaster",
        "environment": "production", "memory_user_id": lifecycle.MEMORY_USER,
        "allowed_namespaces": ["real_life"], "scopes": ["memory:read", "memory:write"], "is_active": True,
    }
    with lifecycle.connection() as connection:
        database, user, address, version = connection.execute("SELECT current_database(),current_user,inet_server_addr(),current_setting('server_version_num')::int").fetchone()
        if database != "plugin_owner_lifecycle_test" or user != "postgres" or not ipaddress.ip_address(address).is_loopback or not 170000 <= version < 180000:
            raise RuntimeError("Disposable PostgreSQL17 fixture required")
        for column in ("issuer", "audience", "subject", "owner_id", "project_id", "project_name"):
            connection.execute(sql.SQL("ALTER TABLE pandora_memory_native.pandora_service_principals ADD COLUMN IF NOT EXISTS {} text").format(sql.Identifier(column)))
            connection.execute(sql.SQL("UPDATE pandora_memory_native.pandora_service_principals SET {}=%s").format(sql.Identifier(column)), (principal[column],))
        # The preceding harness deliberately proved grant rollback. Restore only
        # its disposable fixture permission for the independent transport test.
        connection.execute("UPDATE pandora_memory_native.pandora_project_grants SET can_propose=true,allowed_record_types=ARRAY['fact','outcome'] WHERE id=%s", (lifecycle.GRANT_ID,))
        identity = lifecycle.identity(connection)
        candidates = [lifecycle.candidate(connection), lifecycle.candidate(connection)]
    settings = conninfo_to_dict(lifecycle.DSN)
    config = {"host": "127.0.0.1", "port": int(settings.get("port", "5432")), "username": "postgres", "database": "plugin_owner_lifecycle_test"}
    password = settings.get("password") or os.environ.get("PGPASSWORD")
    if password:
        config["password"] = password
    fixture = {"principal": principal, "candidates": candidates, "grant_id": lifecycle.GRANT_ID,
               "owner": {"ok": True, "auth_issuer": lifecycle.ISSUER, "auth_subject": identity["subject"],
                         "organization_id": "2270b266-59da-4c39-bfd9-9f8d08352af0", "role": "owner", "authentication": "dedicated_oauth"}}
    environment = os.environ.copy()
    environment["MEMORY_OWNER_TRANSPORT_TEST_CONFIG"] = json.dumps(config)
    subprocess.run(["node", str(ROOT / "tests/memory-owner-native-driver.mjs")], input=json.dumps(fixture), text=True, env=environment, cwd=ROOT, check=True, timeout=45)


if __name__ == "__main__":
    main()
