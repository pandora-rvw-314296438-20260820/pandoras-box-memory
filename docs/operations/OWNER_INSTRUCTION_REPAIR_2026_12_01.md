# Documented Memory instruction repair

## Delivery envelope

Current owner request: fix Pandora Connect, 2026-12-01. Memory source is repository ID `1346392092`, `pandora-rvw-314296438-20260820/pandoras-box-memory`, base `87ebd05c8cc764e6005bcba2e28873a09aa43b92`. The isolated branch is `fix/documented-memory-instructions-20261201`. The paired gateway is repository ID `1345495177`, current name `besfeng23/pandoras-box`, base `ea377cb008e01a8fcff524172ef3b63fb467860d`.

The current Memory bridge selects isolated Tokyo project `xyefkykwuppbweabvvmk`. Legacy environment values and unmerged relocation proposals are not deployment authority. Live readback confirms active workload and project grants, adequate narrow database privileges, and no evidence function invocation or persisted candidate for the failed instruction save.

A subsequent submission using the existing supported verified-repair contract reached the evidence function and failed at 04:08:04 UTC with PostgreSQL SQLSTATE `22023`, `cannot call populate_composite on a scalar`. Scoped reconciliation found no candidate or review item. The adapter pre-stringified its object before the pinned postgres.js driver serialized the JSONB parameter again. The repair binds `tx.json(insert)` instead, preserving the fixed SQL, insert allowlist and transaction. A regression exercises the actual pinned driver wire serializer for both native/compatibility candidate and review writes.

## Scoped implementation

- Align native and compatibility intake with an `owner_instruction` kind: documented stage, explicit user-instruction provenance and reference, review only.
- Preserve all verified-outcome evidence/digest requirements, privacy scanning, authentication, active project/namespace grants, transaction and idempotency checks.
- Correct the JSONB insert parameter so the driver sends one object rather than a double-encoded JSON scalar.
- Add opt-in bounded proposed retrieval separate from canonical records, constrained by exact authenticated user/project/namespace, read/propose access and a matching pending review item.
- Keep approved context, freshness, counts and precedence unchanged. No database relocation, generic SQL endpoint, broad grants or automatic canonical promotion.

## Acceptance and release

Verify valid explicit/legacy instructions, invalid kinds and inflated proof, exact replay/conflict, privacy and isolation, default exclusion, opt-in readback, and no canonical contamination. Complete active repository checks and independent substantive review. Deploy exact reviewed Edge handlers and Memory route before the matching gateway behavior, then prove an actual governed save and exact-ID recall. Provider READY, source merge and successful round trip are separate states.

## Rollback

Previous Memory Vercel deployment is `dpl_BMQ4ku2Emq6BpdN4duRBzpns4i9Z` at `1db837852000ec72e214b75f178740037dfe86e3`; previous gateway is `dpl_G7QWFsjFaD5FiiFX215tgYDXtsWb`. Memory main has two later migration-source-only commits; this repair preserves those files without applying them. Preserve pre-change evidence/search Edge bundles and restore them with matching gateway code if verification fails. Do not delete already persisted candidates. No new database migration is planned.

This file records the repair plan and verified starting state, not a claim of release or production success.
