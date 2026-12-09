# Visible Creation Memory Evidence Contract — 2026-09-02

Status: SOURCE CANDIDATE / REVIEW-GATED. This file is source evidence for PR #30; it is not production deployment proof.

## Authority and isolation

- Canonical Memory project: `7c686cbd-d968-49d5-86cc-918f5e777bd2` / `mcpmaster-pandoras-box` / namespace `real_life`.
- Service principal: `projectos-mcpmaster-production` with an active production project grant and `can_propose=true`.
- Candidate intake never writes canonical Memory directly. `canonical_memory_written=false` and human review remains required.
- The automatic lifecycle path reuses the existing HMAC-authenticated ProjectOS learning transport and additionally binds typed lifecycle fields into a recomputed SHA-256 context hash.

## Governed evidence kinds

`verified_build`, `verified_preview`, `verified_publish`, `verified_repair`, and `repeated_failure` are the only Visible Creation evidence kinds accepted by source.

Verified build/preview/publish/repair evidence requires authoritative lifecycle identifiers and SHA-256 source/artifact digests appropriate to its proof stage. `verified_publish` requires `production_verified`. `repeated_failure` requires a bounded failure fingerprint and recurrence count rather than raw provider errors.

## Privacy boundary

The lifecycle payload contains only bounded enums, UUIDs, timestamps, counters and cryptographic digests. It does not contain raw prompts, source chunks, environment values, credentials, raw provider arguments/results/errors, or customer text. Existing Memory privacy scanning and project/grant authorization remain in force.

## Exact source binding

- `supabase/functions/pandora-projectos-bridge/index.ts`
  - Git blob: `27e1a1d6ef2658343add4b927ffcd9211a6e1ef2`
  - Raw SHA-256: `3733beca22f535a6bbe061aed072319bac22f1b4b9fb3cee82757bcc5d380a03`
- `supabase/migrations/20260907051800_memory_projectos_indexed_search_v1.sql`
  - Git blob: `1c95c8a81a7c9872ce6180eef77ad0825f9ee794`
  - Raw SHA-256: `8a75a5e61e47dec4ec021805e5340ae2cd989621c5b0b2ecd64dbc732634092e`
  - Scope: service-role-only exact-project indexed retrieval; no broader authorization.
- `supabase/functions/pandora-projectos-learning/index.ts`
  - Git blob: `1ee821c8e362a1fd240af80611c8286f287c3131`
  - Raw SHA-256: `1b0856d71c679e824051f2ef03a9be0561da58901c3bfae9b4789499de33f554`

Acceptance remains fail-closed until exact-head CI passes, PR #22 merges, the changed Edge functions are deployed from merged source, and live readback confirms the deployed contract.


## Source-only refresh for growth intake PR #126 — 2026-09-29

The earlier bindings above remain historical evidence. At base `602e8d02293b7439934c45a8531688412712504e`, the unchanged bridge has raw SHA-256 `5e1f1bcdf5e18e96ac433ab836e97f4e532d1c5d11ce85da20ff5d5324eaf64b`. PR #126 adds a separate review-only growth intake branch to the learning handler, whose current raw SHA-256 is `7bc75666158dacabf02f57720e1d0824b4900e99a8cde68e12d7ba1d504d0b1e`.

The existing Visible Creation taxonomy, metadata-only privacy boundary, project/grant checks, and pending-review behavior remain intact. These are source bindings only. They do not update the historical deployed baseline, authorize activation, or claim runtime parity. See `GROWTH_LEARNING_INTAKE_PHASE_A_2026-09-29.md` for the bounded growth source proof and remaining release requirements.

## Authenticated marker correction for PR #126 — 2026-09-29

The learning handler now rejects inconsistent growth markers after HMAC verification so a growth event cannot fall back into generic or Visible Creation intake. The corrected learning-handler raw SHA-256 is `f9aad93caab86e216bb9cd94406d77cd9345db6b4b3cb7d50c810f5a2790669b`; Git blob `ba1b614d146f5f8535aac0b1963255e23a0ecbb6`. The valid Visible Creation route and its existing checks are unchanged. These updated source bindings supersede only the prior handler binding, without changing historical release or deployment evidence.

## Source-only binding correction for PR #156 — 2026-12-09

The dated source and release claims above remain historical evidence. This
correction binds the current source candidate; it does not change the recorded
September provider baseline, authorize activation or promotion, or establish
deployment/runtime parity.

Current main `e4b3234947ccff4a02c9c1c296417e4cb46e1739` and the initial PR #156
candidate `6f1c0358fb7026518209b31d6641b94b2d8245e0` contain identical bridge and
learning-handler bytes:

| Source | Git blob | Raw SHA-256 |
| --- | --- | --- |
| `supabase/functions/pandora-projectos-bridge/index.ts` | `ffecf207d6cf345729f79313e7b9212c188545b0` | `3ff6eecd64ca752d1f97b7884a8d2ff479b67c21b1b63bbf2107616405800125` |
| `supabase/functions/pandora-projectos-learning/index.ts` | `ba1b614d146f5f8535aac0b1963255e23a0ecbb6` | `f9aad93caab86e216bb9cd94406d77cd9345db6b4b3cb7d50c810f5a2790669b` |

PR #153, commit `f2be158b5456af5a49d677864b6a3ca86979cafc`, added the bridge's
documented owner-instruction intake and already updated the candidate bridge
digest in `recovery/evidence/memory-evidence-intake-activation-release-manifest.md`.
This evidence document had retained only older bridge digests. The unchanged
Visible Creation verifier therefore failed its exact-byte binding assertion on
both main and the initial PR #156 candidate.

Owner instructions are a separate documented-evidence kind; the five Visible
Creation lifecycle kinds and their proof requirements remain present. The learning
handler is unchanged from the authenticated-marker correction above. Existing
project/grant authorization, metadata-only lifecycle persistence and pending-review
requirements remain the source contract. This correction changes no runtime
source, verifier assertion, project identity, permission or approval rule.

These digests supersede only the earlier bindings for current-source validation.
Exact-candidate CI and fresh provider/readback evidence remain required for any
later release or live-behavior claim.
