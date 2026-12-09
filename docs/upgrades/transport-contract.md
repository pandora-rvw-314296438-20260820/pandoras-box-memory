# Memory web transport contract

Source date: 2026-12-09. Scope: the web routes and their provider clients on the
`upgrade/memory-capability-contract-20261209` development candidate. This is
implementation and local synthetic evidence, not deployment or live authorization
proof. The delivery envelope identifies the source authority and excluded lanes.

## What is bounded

| Surface | Actual inbound UTF-8 bytes | Body-read time | Provider time | Actual JSON response bytes | Automatic retries |
| --- | ---: | ---: | ---: | ---: | --- |
| `/api/pandora/memory/search` | 65,536 | 5 seconds | 15 seconds total across attempts | 500,000 | At most 3 attempts for `search` / `health` only |
| `/api/projectos/memory/search` | 65,536 | 5 seconds | 8 seconds total across attempts | 500,000 | At most 3 attempts for `search` / `health` only |
| Both `memory/evidence-candidates` routes | 16,384 | 5 seconds | 15 seconds | 500,000 | One attempt |
| `/api/mcp` | 65,536 for POST | At most 5 seconds, within the overall deadline | 15 seconds overall, including body read | 500,000 | One attempt for every method |

The two ordinary web request phases are sequential: native search/evidence may
spend up to approximately 20 seconds and compatibility search up to approximately
13 seconds across body intake and provider transport. Health calls have no request
body phase. Timers bound asynchronous waiting, subject to normal event-loop
scheduling; this is not a hard real-time CPU guarantee.

`lib/http/bounded-transport.ts` counts bytes as chunks arrive. It checks a valid
Content-Length declaration early and still counts actual bytes when the header is
absent or inaccurate. Oversized bodies are cancelled without first materializing
all content. Malformed declarations, invalid UTF-8, non-object JSON, malformed JSON,
stream errors and stalled intake produce controlled errors. A large declaration
is rejected before pulling body chunks. Content-Length is not used as permission
to accept more actual bytes.

The provider response cap applies to the streamed body and the JSON actually sent
to the caller after serialization. This matters because number normalization and
added outcome metadata can increase output size. Non-JSON media types, malformed,
empty or non-object JSON are rejected with a bounded 502 response. Provider error
pages and thrown diagnostic text are not relayed as JSON. Valid structured errors
retain their status and machine-readable error information.

## Authentication and routing

The ordinary Memory routes check for an existing workload credential before
reading the body. This is only a presence check. The existing provider boundary
continues to validate signature, issuer, audience, scope, namespace and project
grants. The dedicated `x-pandora-vercel-oidc` header still takes precedence over the
Bearer fallback, and the provider receives it through the same dedicated internal
header. No credential is returned, stored, or introduced into a browser flow.

The native client retains the fixed `xyefkykwuppbweabvvmk.supabase.co` origin and
existing `pandora-memory-search` / `pandora-memory-evidence` paths. Compatibility
search retains `ivmvufhcsezyhczzondn.supabase.co/functions/v1/pandora-projectos-bridge`.
Compatibility evidence continues using the native evidence client with
`submit_legacy_evidence_candidate`; native evidence uses
`submit_evidence_candidate`. These identities are unchanged. Both fixed-origin
clients now also reject a nondefault port; explicit HTTPS port 443 normalizes to
the same allowed origin. Configured foreign/malformed URLs fail before dispatch.
Redirects remain disabled.

MCP retains its preexisting target derived from `NEXT_PUBLIC_SUPABASE_URL`, followed
by `/functions/v1/pandora-machine-gateway`. It does **not** acquire the native or
compatibility client's fixed project pinning. Missing/invalid URL configuration is
a controlled error. Authorization is still verified upstream; the local missing
Authorization response retains protected-resource discovery metadata. MCP protocol
and session headers are forwarded, upstream authentication challenges and session
headers are preserved, and redirects are now disabled to prevent automatic
credential forwarding to another location.

Search keeps its existing allowed-field filtering; evidence keeps its existing
unexpected-field rejection. This change adds no SQL, namespace inference,
permission, approval, proposed/canonical separation, provider migration or new
persistence semantics.

## MCP response modes

The checked-in `supabase/functions/pandora-machine-gateway/index.ts` returns JSON
for discovery and JSON-RPC methods, and an empty 202 for
`notifications/initialized`. Its implementation does not emit Server-Sent Events.
The web route preserves JSON and bodyless 202/204 acknowledgements. An unexpected
SSE response is rejected as a protocol mismatch. SSE streaming is not claimed or
silently simulated by this change; introducing it would require its own bounded
streaming contract and gateway implementation.

## Deadlines and outcome uncertainty

A shared abort signal covers each provider request, its response consumption and
any permitted read backoff. Waiting also races the signal, so an adapter that
ignores abort cannot hold the caller indefinitely. A late fetch response is
cancelled. Timers and parent abort listeners are removed on completion. Cancelling
a body is best effort and is never awaited indefinitely.

**Transport cancellation does not prove rollback.** Once a possible write is
handed to fetch, a lost response, deadline, caller cancellation, invalid/oversized
response or ambiguous provider server error may leave the database result
unknown. Ordinary bridge errors include:

```json
{
  "ok": false,
  "error": "bridge_timeout",
  "outcome_unknown": true,
  "retryable": false,
  "reconciliation_required": true
}
```

These flags are not added to predispatch body/auth/configuration failures or to
read-only calls. A valid, nonambiguous provider rejection retains its existing
error contract. Single-attempt writes remain single-attempt even when an
idempotency key is present.

MCP local transport failures use a JSON-RPC error with the original scalar request
ID and put the same flags in `error.data`. Possible-write server/internal JSON-RPC
errors (`-32603` and `-32099` through `-32000`) are also treated as uncertain even
when their HTTP status is 200: the current gateway can report a failed/lost RPC
result that way. Known validation and method-not-found errors stay distinct.
Existing structured error data is retained; a preexisting scalar or array error
data value is preserved under `upstream_error_data` when uncertainty fields are
added. `memory_health`, `memory_search` and the existing read-only protocol messages
are recognized as reads; unknown tools/methods are conservatively possible writes.
No MCP method is automatically retried.

The caller must resolve an uncertain result against authoritative upstream state,
using the original idempotency key and scoped record/reference where available,
before deciding whether to resubmit. This transport change neither introduces a
reconciliation worker nor grants authority to replay a write.

## Local verification

Run:

```sh
node --test tests/memory-web-transport.test.mjs tests/memory-proposed-readback.test.mjs
npm run typecheck
npm run verify:bridge-url
```

The new behavioral suite loads the actual TypeScript routes, clients and helper,
uses real NextRequest/NextResponse and web streams, and replaces only the upstream
network, configuration and clock. It covers credential-before-body rejection,
declared/chunked overflow, exact UTF-8 byte boundaries, stalled streams, cancellation
before and after dispatch, late responses, malformed provider content, serialized
response expansion, fixed routing, preserved payload/auth headers, retry scope,
single-attempt mutations and JSON-RPC uncertainty. It makes no network or provider
calls and uses no real credentials.

The existing proposed-readback timing tests still prove the native 15-second
shared retry budget, including multiple attempts that consume that budget. Their
VM harness now loads the actual shared helper on the same existing fake clock and
gives its synthetic JSON responses their real media type; the prior timing,
attempt-count and response-size assertions remain intact.

Source-level negative tests do not establish current deployed behavior, database
commit/rollback guarantees, end-to-end workload authorization, hosted isolation or
recovery. Those remain separate release gates. Reverting this development change
restores the previous web transport without a database migration.
