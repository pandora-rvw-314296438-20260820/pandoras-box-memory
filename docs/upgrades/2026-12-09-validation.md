# Memory upgrade: implementation and validation record

Date: **2026-12-09, Asia/Manila**. Development base:
`e4b3234947ccff4a02c9c1c296417e4cb46e1739`, repository
`pandora-rvw-314296438-20260820/pandoras-box-memory`.

## Result

The candidate improves current task-aware retrieval, bounds the existing web
transport, and completes the owner account/consent experience. It includes a
dependency-ordered full-potential execution plan. It does not claim completion of
that entire plan or production deployment.

The August archive was preserved as historical evidence. Its old defects and
dependency audit were not copied into the current release status. Current main was
read again before packaging and still resolved to the base above.

## Implemented behavior

1. **Retrieval:** independently bounded query/task/capability compilation, six/four/two
   reserved term budgets with redistribution, Unicode/case deduplication, a
   count-only query-plan descriptor, and task-inclusive retrieval hashes. The
   canonical and Tokyo helper/handler copies are identical. Existing grants,
   namespaces, typed classes, approved/proposed separation and SQL remain intact.
2. **Transport:** streamed request/response caps, bounded intake and provider waits,
   JSON validation, cancellation, fixed-origin port validation, preserved read-only
   retries, and explicit post-dispatch mutation uncertainty. MCP preserves the
   current JSON/empty-acknowledgement protocol; it does not claim SSE support.
3. **Owner access:** verified-session home states, device-scoped sign-out, robust
   existing-account email sign-in, exact consent request preservation, bounded
   pending states, sanitized errors, deliberate SDK redirect handling and readable
   mobile consent. No search backend, memory totals or production-health badge is
   fabricated.
4. **Authentication return:** one shared same-origin destination validator protects
   both email return construction and the actual callback. It rejects slash/backslash
   and normalized double-slash escapes while retaining valid consent parameters.
5. **Delivery:** pinned browser test dependency, reproducible `npm test`, type
   generation before a clean typecheck, exact-source/lockfile CI, relevant native
   and compatibility path triggers, and a secret gate that covers web/Edge runtime
   roots without saving matching secret bytes to a temporary file.

## Local evidence

| Check | Observed result | What it establishes |
| --- | --- | --- |
| `npm test` | **154 passed, 0 failed, 0 skipped** | Existing and new Node behavioral/source contracts; actual route/client/helper execution against controlled dependencies |
| `npm run typecheck` | **Passed** | Next route type generation and strict web TypeScript compatibility |
| `npm run build` | **Passed** | Optimized Next.js 16.4.6 build using synthetic public Supabase configuration |
| `npm run test:browser` | **12 scenarios passed** | Built application and real installed Supabase SDK against intercepted auth fixtures; desktop/mobile/keyboard behavior |
| Pinned `postgres@3.4.7` JSONB wire-serializer suite | **3 passed** | Native and compatibility candidate/review payload binding, using a local protocol peer and the actual driver |
| Evidence intake source and activation checks | **Passed** | Current governed source/activation/rollback declarations stay intact |
| Evidence intake behavioral runner | **All four variants passed** | Original/native/compatibility candidate privacy, review and idempotency fixture behavior |
| Bridge URL/read-retry contract | **Passed** | Existing provider targets and retry classification remain bound |
| Migration authority check | **Passed: 143 entries** | Source authority classifications remain consistent; no migration was authored/applied here |
| Growth-context and M5 task-aware contract checks | **Passed** | Existing source contracts remain consistent |
| Literal-secret gate and `git diff --check` | **Passed** | Covered runtime-source pattern checks and diff hygiene |
| Production dependency audit | **0 reported vulnerabilities** | Registry advisory result for the maintained dependency set on this date; not proof of absence of all vulnerabilities |

The Node suite includes forty new transport tests, seventeen retrieval tests,
four callback tests and sixteen owner-helper/destination tests, alongside existing
contracts. Its count is not comparable to the different test suite in the August
archive.

Browser evidence used **Playwright 1.62.1** and **Chromium 149.0.7827.0** available in
the execution environment. The default Playwright browser-download host returned
403; the available local browser was used successfully. CI installs the browser
associated with the pinned Playwright package and must report its own result.

## Browser scenarios

- Signed-out home, working sign-in navigation, keyboard skip link and desktop layout.
- Exact consent return path, existing-account-only email request and duplicate-submit prevention.
- Rate-limit and uncertain server-error states with preserved email input.
- Verified fixture account and local-device sign-out.
- Missing authorization request and signed-out consent round trip.
- Mobile consent with long client names, return URLs and scope names, including a 320px overflow check.
- Approval and denial following the validated provider return.
- Unconfirmed decision and unsafe redirect: no false success, automatic repeat or navigation; request readback required.
- Mismatched authorization details never enable a decision button.

Screenshots were visually reviewed at desktop and mobile sizes. Review led to
replacing emoji-rendered arrows with inline SVG and avoiding a duplicated oversized
client-name heading while keeping the complete identity in the details. Browser
requests to auth/provider destinations were intercepted; no real sign-in email,
account authorization, token or provider mutation was used.

## Review corrections

Additional same-model cross-lane review found and verified fixes for:

- a normalized `//host` return path escaping on the callback's second URL parse;
- possible-write HTTP 200 JSON-RPC server/internal errors missing uncertainty;
- nondefault ports passing hostname/path-only pinned-origin checks.

Root integration review additionally caught Supabase SDK consent auto-redirects
occurring before application validation. Both decision calls now explicitly set
`skipBrowserRedirect: true`, with behavioral tests. Returned retryable/5xx sign-in
errors are treated as uncertain delivery and are not automatically repeated.

This review is useful additional evidence. **It is not a different-vendor release
approval.**

## Proof not claimed

- Fresh hosted database/migration parity, live RLS or concurrent transaction tests.
- A new preview or production deployment tied to this candidate.
- Real-account authentication or OIDC positive/negative runtime journeys.
- A full owner search/review/correction workspace; current browser access and machine
  retrieval are separate authorization contracts.
- Corpus-level retrieval quality gains or semantic-provider activation.
- Backup/restore, erasure or production rollback rehearsal.
- Completion of the larger full-potential roadmap.

No database migration, project grant, provider target, secret, paid-model activation
or production setting was changed. The current source's historic runtime documents
remain dated evidence; this record does not relabel them as fresh provider truth.

## Release disposition

**Implemented and locally tested candidate; production release blocked by missing
release evidence.** Require exact-head CI, the applicable independent review,
authorized immutable deployment, live authentication/isolation/readback and rollback
proof before a production-complete claim. Active PRs #155, #150 and #148 were not
merged or changed. Recheck their interfaces and current main before merging this
branch.

See `2026-12-09-delivery-envelope.md`, `transport-contract.md`,
`retrieval-query-contract.md` and
`../roadmap/MEMORY_MAXIMUM_POTENTIAL_EXECUTION_2026-12-09.md` for scope, limits,
acceptance and the next dependency-ready product increments.
