# Source-bound documented correspondence

This scoped candidate extends Memory main
`e4b3234947ccff4a02c9c1c296417e4cb46e1739` after PRs #153 and #154. It adds only the remaining
intake and opt-in pending-readback contract for source-backed correspondence. It preserves #153's
`owner_instruction` compatibility inference, JSONB object binding, and bounded
pending-candidate readback, plus #154's single fifteen-second proxy budget and
deadline regressions. The previously reviewed candidate on #153 is superseded
as a release basis; this reconciled candidate needs its own source review.

## Contract

- An explicit `evidence_kind: documented_context` requires
  `proof_stage: documented`.
- A `source_reference` evidence ref must exactly match
  `provenance.source_locator` after normal bounded text normalization.
- Existing source type, ISO observation time, text-size, privacy, namespace,
  workload identity and project-grant checks remain mandatory.
- No artifact digest is required for documented correspondence. Engineering
  outcome kinds retain all original stage, reference-type and digest checks.
- The backend does not infer this new kind. Its existing omitted-kind inference
  remains restricted to documented owner instructions with `user_instruction`
  provenance and reference. Explicit invalid kinds are still rejected.
- Persistence remains pending review and append-only, with canonical writes
  disabled. Existing replay/conflict handling and review reconciliation remain.
- Existing opt-in pending readback includes this kind only at documented proof,
  under the same identity, project, namespace, privacy and review-linkage checks.
  It remains separate from approved canonical records and counts.

The new kind is stored in existing metadata and tags. No migration, grant change,
database relocation, canonical promotion, or broader retrieval access is needed.

## Live baseline and release scope

An earlier read-only provider check found Tokyo `xyefkykwuppbweabvvmk` evidence function
version 4 active, with `owner_instruction` handling and `tx.json(insert)` already
deployed. Its bundle digest was
`fab2f4fac915dd3e9945e1aaffa59fff84fe93665185708c6bda90e5e7b510b7`.
The new `documented_context` kind was absent. This check establishes the evidence
function observation only; it does not establish the current release baseline,
other deployments or saves. Re-read current provider state before release.

The candidate `pandora-memory-evidence` and `pandora-memory-search` bundles under
`ops/memory-cutover/tokyo/functions/` need deployment for this extension.
Re-read and preserve both current bundles before any authorized release. The
search allowlist must support the new kind before documented-context intake is
enabled. Rollback must preserve PR #153's instruction, JSONB, and readback fixes;
use the exact pre-change evidence version 4-or-later and search bundles, never
the older evidence version 3.
Keep pending candidates intact and verify authenticated persistence/readback
separately after release.

### Activation mapping

| Changed runtime source | Active deployment target |
| --- | --- |
| Tokyo `pandora-memory-evidence/evidence-intake.ts` and `compat-evidence-intake.ts` | Supabase `pandora-memory-evidence` in Tokyo |
| Tokyo `pandora-memory-search/proposed-candidate-read.ts` | Supabase `pandora-memory-search` in Tokyo, imported by its `native-client.ts` |
| `supabase/functions/pandora-memory-bridge/index.ts` and `pandora-projectos-bridge/index.ts` | Historical validator mirrors, kept aligned; not the active proxy targets |
| `supabase/functions/pandora-memory-search/proposed-candidate-read.ts` | Canonical search source mirror, kept byte-identical to the Tokyo module |

Vercel's `app/api/pandora/memory/search/route.ts` and evidence-candidate routes
import only the HTTP proxy; they do not import these validators or readback
modules. This additive extension therefore adds no Vercel code change. However,
pending recall requires PR #153's existing Vercel route change that forwards
`include_proposed`. Commit `1db837852000ec72e214b75f178740037dfe86e3` lacks that
field, while PR #153 commit `f2be158b5456af5a49d677864b6a3ca86979cafc` includes it.
Verify the live Vercel source before release: if it still predates #153's route,
deploy that reviewed prerequisite as well. The evidence-only live baseline
check above does not establish the Vercel or search deployment versions.

A previous Vault-backed Vercel metadata read found production deployment
`dpl_3BwQ6AewGsuNHAVEqdNDmVhFzcg1` ready at source
`f2be158b5456af5a49d677864b6a3ca86979cafc`, satisfying the route prerequisite at
the provider deployment metadata level at that observation. It does not certify
the current alias or PR #154 deployment. Current source, alias binding and
authenticated behavior still require release-time verification. This extension
requires the evidence and search Edge bundles, with no further Memory Vercel
source change.

## Verification scope

The existing evidence behavior suite exercises all four validator mirrors. Added
cases cover documented correspondence, explicit source binding, provenance,
inflated proof rejection, missing-kind rejection, unchanged engineering hash
requirements, privacy/access gates, replay and conflict behavior. Pending-readback
tests cover the new kind, reject inflated proof and preserve canonical exclusion
and exact isolation. Existing owner-instruction, JSONB serialization and proxy
deadline regressions remain intact. The fifteen-second shared deadline,
single-attempt writes, retry limits and response-size limit are preserved.

This document describes source behavior and the observed starting state. It does
not claim independent review, remote CI, deployment, or production persistence.
