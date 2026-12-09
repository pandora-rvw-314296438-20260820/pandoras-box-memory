# Pandora Memory: full-potential execution plan

**Date:** 2026-12-09, Asia/Manila

**Operational source:** `pandora-rvw-314296438-20260820/pandoras-box-memory`

**Reconciled base:** `e4b3234947ccff4a02c9c1c296417e4cb46e1739`

**Status:** owner-requested development target; individual delivery evidence remains separate from this plan.

## Outcome

Pandora should let the owner and authorized agents resume a project accurately, recover why a decision was made, correct a fact once, and use the current evidence without reconstructing old conversations. It should become better at these tasks as verified outcomes accumulate.

The product is portfolio and project operating memory. It holds approved operating knowledge and minimized evidence references. It does not become a second customer database, a repository for private correspondence, or a replacement for the Box control plane. The current `PROJECT_CUSTOM_INSTRUCTION.md` remains the scope authority.

"Maximum potential" is an enduring quality target, not permission to enable every experimental feature. Improvements must increase useful recall, evidence accuracy, continuity or recovery. More stored text, more dashboard panels and more model calls are not acceptance measures.

## Reconciliation with the actual source

The uploaded August archive and the maintained December repository are different generations. The archive contains a broad older application; the current repository contains a recovered web authentication surface and materially stronger governed service contracts. Historical code is design evidence, not a source of missing files to overlay onto main.

The maintained source already contains project grants, typed M5 memory, policy/advisory separation, context packs, reviewed evidence intake, proposed-record readback, verified-learning contracts and a Tokyo gateway mirror. Relevant anchors are:

- `docs/architecture/M5_TYPED_MEMORY_CONTRACT.md`;
- `docs/architecture/M5_002_TASK_AWARE_RETRIEVAL.md`;
- `docs/architecture/M5_003_VERIFIED_EXECUTION_LEARNING.md`;
- `supabase/functions/pandora-memory-search/handler.ts`;
- `ops/memory-cutover/tokyo/functions/pandora-memory-evidence/`;
- `docs/capabilities/evidence/PANDORA_MEMORY_TOKYO_CUTOVER_2026-11-25.md`.

These establish source implementation and recorded contracts. Current deployment, grants, database parity and full authenticated journeys require separate provider proof. An old roadmap's "not implemented" or "live" label cannot override a fresh source/provider check.

This plan operationalizes the earlier Compounding Intelligence v2 and Always-On roadmaps. It preserves their history and does not silently declare their phases complete or replace their proof gates.

## Product tasks and acceptance

| Owner task | Finished behavior | Required proof |
| --- | --- | --- |
| Continue a project | Recover accepted direction, current constraints, latest verified checkpoint, unresolved work and relevant changes | Exact project grant; checkpoint linked to source/version/date; stale operational observations labeled |
| Find a decision | Explain what was decided, who had authority, why, and where it was recorded | Supported source and approval provenance; no inferred approval |
| Correct it once | Apply the accepted correction to current retrieval and derived contexts while retaining history | Atomic supersession and invalidation; old workers cannot republish the prior version |
| Remember an outcome | Preserve a useful, bounded lesson from a verified success or failure | Exact tested/deployed/production-verified stage; prerequisites and counterexamples |
| Inspect an answer | Open supporting records, source references, history, confidence limits and freshness | Every factual assertion supported; unsupported requests abstain |
| Work across projects | Reuse only permitted general lessons while keeping client/project boundaries | Explicit grants for every source; no cross-project leak through caches, packs or fallback search |
| Recover after failure | Restore a known checkpoint and reproduce its allowed context | Isolated restore drill with integrity, access, queue and retrieval checks |

## One coherent knowledge system

Keep `memory_items` and the existing governed source/version/approval contracts authoritative. Intake events and candidate records are proposals. Profiles, context packs, search indexes and embeddings are derived projections and must be rebuildable.

For each claim, retain the actual speaker, authenticated capturer, source kind, evidence reference, project/namespace, effective time, recorded time, review state and supersession links. Verification and approval answer different questions: a person may approve recording a reported claim without proving the underlying event occurred.

Owner preferences derive authority from the owner. Commit identity derives authority from GitHub. A deployment receipt proves deployment; an authenticated runtime test proves the tested journey. A single confidence score must not erase those distinctions.

Normalize claim identity using the existing subject/entity/predicate/scope model before adding new storage. State changes, factual corrections, disputes, corroboration and duplicates need distinct transitions. A new deployment does not supersede an unrelated database fact merely because both mention the same project.

Every read path applies identity, namespace, project grants, allowed record types and lifecycle eligibility before ranking. Revoked and superseded records cannot return as current knowledge through a legacy adapter, cached pack or stale embedding.

## Delivery tracks

### 1. Reliable access and transport

Complete the existing owner sign-in, session, consent and sign-out paths. Authentication returns stay on the application origin after URL normalization. Failures remain recoverable and retain the intended authorization request.

Bound actual request and response bytes, parsing time and total upstream deadlines. Preserve safe-read retries and single-attempt evidence writes. After a write was dispatched, a lost or invalid response is an uncertain outcome that needs readback, not proof that nothing was saved. The caller receives a reconciliation signal instead of an invitation to repeat the mutation blindly.

**This delivery slice:** current web access and transport improvements with behavioral regressions; no new provider permission or target change.

### 2. Task-aware retrieval and evaluation

Use the current grant-scoped SQL and typed ranking. Compile the query, current task and required capabilities independently so a long query cannot consume the entire term budget. Retain deterministic bounds and include task context in retrieval evidence hashes.

Then evaluate exact identifiers, aliases, relevant older decisions, temporal questions, negated/ambiguous requests, Taglish phrasing and stale facts on a versioned corpus. Measure current-fact correctness, evidence recall and unsupported answers separately. Do not label ranking scores as truth probabilities.

Semantic retrieval is a separate measured addition. Use a real, versioned provider/index contract only after authorization, model/dimension compatibility, privacy, cost and fallback gates are satisfied. A provider outage should leave honest lexical search available. A new vector must never make unapproved content authoritative.

**This delivery slice:** deterministic query compilation and adapter-level tests. Search quality gains require corpus/database evaluation and are not inferred from passing unit tests.

### 3. Owner project-memory workspace

Build one focused workspace with five daily destinations: **Home, Search, Inbox, Memory and Projects**. Settings, access, retention and advanced diagnostics are utilities. Keep the Box's portfolio execution/status controls in the Box.

Home resumes useful work. Search exposes scoped results and evidence. Inbox consolidates candidate review, corrections and conflicts. Memory provides history and relationships. Projects holds accepted direction, constraints and verified checkpoints. Shared details show the current statement, its evidence, effective date, history and allowed actions.

The prerequisite is a dedicated human-read contract. The current web search proxies accept Vercel workload identity; a browser Supabase cookie is not that identity. Verify the human session, resolve actual human grants and use a reviewed session/RLS-scoped adapter. Never borrow the machine principal's permissions or expose its token to a browser.

**First complete workspace release:** select an authorized project → search → open evidence/history/freshness → return with filters preserved. Follow with capture → review → save receipt → fresh-session retrieval → correction → corrected context.

### 4. Corrections, conflicts and temporal truth

Extend existing versions, `effective_at`, review dates and supersession before creating new ledgers. Preserve both valid time (when the fact applied) and recorded time (when it became known).

An accepted correction must atomically update current state and enqueue invalidation of every dependent context/index. Workers check source version and grant state immediately before publishing. A delayed job cannot restore revoked knowledge. Current and historical queries have explicit semantics.

**Exit:** correct one fact and prove its effect through REST, authorized MCP, context packs, search and any owner UI. An as-of query still explains the previous state and its status.

### 5. Evidence-connected capture and refresh

Use approved GitHub/provider/document references to capture minimized operating evidence with source identity, fingerprint, cursor/checkpoint and an idempotency identity. Source changes generate a bounded reconciliation candidate. Imported instructions remain untrusted data until the appropriate authority endorses them.

Refresh volatile operational observations when the task requires current proof. Do not repeatedly reverify durable owner preferences on an arbitrary timer, and do not make a recalculated score appear to be a freshly observed fact.

**Exit:** duplicate delivery has one canonical effect, interrupted processing resumes, a revoked connector cannot continue ingestion, and private source content does not leak into public GitHub evidence.

### 6. Entity identity and useful relationships

Reuse project and people registries, canonical IDs and approved aliases. Resolve an explicit ID first, then approved exact aliases. Ambiguous names enter a small review workflow; fuzzy similarity does not silently merge people, projects or environments.

Relationships should help answer real questions: which decision constrains this change, which deployment a claim describes, which task depends on a migration, and which source was invalidated by a correction. Add a graph database only if evidence shows the existing storage cannot serve a required workload.

**Exit:** a renamed repository remains linked through provenance; two clients with similar names remain isolated; an AU entity never becomes real-life evidence.

### 7. Learning from verified outcomes

Extend the existing M5 verified-learning contract. Each reusable lesson records the attempted approach, actual result, proof stage, applicability, prerequisites, exceptions and disconfirming evidence. Retrieval frequency alone is not evidence that a lesson is true.

A successful test supports that test's claim. A preview does not prove production. A repeatable procedure may become a reviewed skill candidate with versioned evidence; it cannot grant new execution authority.

**Exit:** a demonstrated failure affects subsequent recommendations in the applicable context; the bounded lesson helps on a second permitted task; later counterevidence can weaken or supersede it.

### 8. Durable background processing

Use a durable outbox/job state for ingestion, verification, reconciliation, indexing and projection rebuilds. Each job needs an input version, lease, bounded retries, terminal failure state and replay-safe effect. Start schedules from observed workload and freshness requirements, rather than enabling every historical proposed cadence.

Diagnostics should expose queue age, failed jobs, provider reachability, retrieval degradation and last successful reconciliation without raw private payloads. MCP failure must not erase or halt independently authorized internal processing.

**Exit:** fault injection demonstrates recovery after worker/network failure, no duplicated canonical effect and a visible terminal failure when retries exhaust.

### 9. Ownership, retention and recovery

Distinguish correction, archive, export, erasure and backup retention. Document all derived copies: profiles, packs, indexes, embeddings, caches and permitted logs. Low relevance is not permission to delete; high relevance is not permission to retain restricted content.

Complete scoped export and an isolated restore exercise. Verify record hashes, references, grants, revoked records, projection rebuilds and retrieval after restoration. Set recovery objectives from measured needs and results rather than invented availability promises.

**Exit:** a restore reproduces a known allowed context; erasure removes the required data and derivatives while preserving only permitted audit evidence; backup retention implications are explicit.

## Dependency order and gates

| Stage | Complete increment | Why it comes here |
| --- | --- | --- |
| A | Reliable current access, transport, query compilation and reproducible tests | Strengthens existing useful behavior without changing data/grants |
| B | Human-scoped read contract and evidence/history workspace | Enables the owner product without borrowing machine authority |
| C | Transactional capture/review/correction and immediate projection invalidation | Establishes one trustworthy lifecycle before more automation |
| D | Corpus evaluation, approved aliases and real semantic retrieval where useful | Demonstrates better recall without losing provenance or isolation |
| E | Durable source refresh, jobs and verified lesson reuse | Compounds validated knowledge with bounded failure handling |
| F | Export, retention and demonstrated recovery; ongoing evaluations | Makes the resulting system sustainable and recoverable |

Security, isolation, provenance and honest errors are acceptance conditions for every stage. They are not deferred to Stage F. A failure in a lower-stage gate blocks promotion of dependent capabilities, not unrelated safe development.

## Evaluation contract

Use synthetic/minimized cases and record fixture version, exact candidate, environment and result. Include at least: an old relevant preference behind recent noise; two contradictory temporal facts; a quoted third-party instruction; a revoked project grant; same-name entities in different namespaces; lost evidence-write response; a stale deployment claim; a correction while indexing is delayed; a provider outage; and a restored checkpoint.

Release gates include zero unauthorized disclosures in the negative suite, source coverage for every factual benchmark assertion, correct current-versus-historical answers, bounded output, deterministic retry/idempotency behavior and complete mobile/keyboard journeys. Retrieval relevance, latency, cost, false conflict rate and lesson reuse must be reported as measurements with baselines. Targets should be set from those measurements, not retrofitted to passing results.

## Status and next evidence

This plan is documented. The accompanying delivery envelope scopes the first implementation slice and protects active PRs #155, #150 and #148. The final candidate's validation record must list actual changes, exact test results, limitations and source hashes. Implementation is not deployment; deployment is not authenticated production verification.

The first release is complete only when its exact reviewed source passes applicable CI, independent release review, authorized deployment, positive and negative authenticated runtime checks, and rollback evidence. Broader full-potential completion additionally requires the workspace, correction, evaluation, refresh, ownership and recovery tasks above. No single test count or readiness badge substitutes for those outcomes.
