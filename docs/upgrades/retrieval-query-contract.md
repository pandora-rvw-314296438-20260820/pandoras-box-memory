# Retrieval query compilation — 2026-12-09

## Outcome

The existing M5 retrieval adapter now considers query, current task and required
capability text independently. A long query cannot consume the entire input
window before the task is considered. This changes lexical query preparation;
it does not add semantic embeddings, change SQL, widen project grants, or turn
retrieved memory into execution authority.

## Contract

`memory.retrieval-query.v1` observes the current SQL limit of twelve terms, each
three to sixty-four characters. Input scanning is bounded independently to 4,000
query characters, 2,000 current-task characters and sixteen capabilities of at
most ninety-six characters each. Unicode normalization, case folding and
whitespace normalization make equivalent lexical terms deduplicate consistently.
Dots and underscores split capability identifiers into lexical words. Existing
stop words remain excluded. Oversized terms are clipped to the SQL bound and
that clipping is reported as a count.

For M5 typed grants, query/task/capability sources initially receive six/four/two
unique-term slots. A duplicate never uses another slot. Unused slots are
redistributed deterministically across sources until twelve distinct terms are
selected or all sources are exhausted. This is a bounded selection, not a claim
that every word in a large request can fit: eligible, selected and omitted counts
make the limit visible.

Legacy grants continue to use query-only terms and the existing scoped search
RPC. No task or capability text is introduced into that retrieval lane. Project,
namespace, record-class and approved/proposed restrictions are unchanged.

The additive `retrieval_query_plan` response and retrieval-log metadata contain
only version, mode, counts, enablement and truncation flags. They contain no raw
query, task, capability text or selected terms. Per-source selected counts report
coverage: a shared term may count as covered for more than one source, while the
overall selected count remains the number of distinct terms.

Retrieval hashes use canonical JSON including normalized query and current task,
project and namespace, intent/action mode, consequential flag, sorted unique
capabilities, canonical statuses, result limit, proposed-read mode, compiler
version and selected terms. Changing the task therefore changes the logged
request identity; equivalent whitespace/case/capability ordering does not.

## Proof boundary

`node --test tests/memory-retrieval-query.test.mjs` exercises the actual canonical
and Tokyo search handlers with scoped client/RPC fixtures. It verifies source
budgets, late terms, duplicates, input and term bounds, private count-only
descriptors, task-inclusive hashes, legacy behavior, negative authorization and
byte-for-byte source parity. These are local adapter behavior tests. They do not
prove deployed function state, database query quality, or production retrieval.

No production database, provider configuration, grants or credentials are changed
by this implementation. The canonical handler and Tokyo deployment mirror must
ship with their local `retrieval-query.ts` helper as one source artifact.
