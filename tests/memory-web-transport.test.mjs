import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const next = require("next/server");
const root = fileURLToPath(new URL("../", import.meta.url));
const encoder = new TextEncoder();
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json", ...headers },
});
const unknownOutcome = { outcome_unknown: true, retryable: false, reconciliation_required: true };

// Execute the actual handlers, clients and helper. Only the upstream network,
// environment and clock are synthetic; NextRequest/NextResponse are real.
function harness({ fetch: upstream, env = {} } = {}) {
  let now = 0;
  let sequence = 0;
  const timers = new Map();
  const calls = [];
  const setTimer = (callback, delay = 0) => {
    const id = ++sequence;
    timers.set(id, { at: now + delay, callback });
    return id;
  };
  const clearTimer = id => timers.delete(id);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const advance = async ms => {
    const target = now + ms;
    await flush();
    for (;;) {
      const nextTimer = [...timers].filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!nextTimer) break;
      now = nextTimer[1].at;
      timers.delete(nextTimer[0]);
      nextTimer[1].callback();
      await flush();
    }
    now = target;
    await flush();
  };
  class ClockDate extends Date { static now() { return now; } }
  const context = vm.createContext({
    Error, TypeError, URL, Headers, Request, Response, ReadableStream,
    Uint8Array, TextEncoder, TextDecoder, AbortController, AbortSignal,
    Date: ClockDate, setTimeout: setTimer, clearTimeout: clearTimer,
    process: { env: { NEXT_PUBLIC_SUPABASE_URL: "https://configured-memory.invalid", ...env } },
    fetch: (url, init) => {
      calls.push({ url, init, at: now });
      assert.ok(upstream, "unexpected upstream call");
      return upstream(url, init, calls.length);
    },
  });
  const cache = new Map();
  function load(relative) {
    const filename = path.resolve(root, relative);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const code = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: filename,
    }).outputText;
    const localRequire = specifier => {
      if (specifier === "next/server") return next;
      if (specifier.startsWith("@/")) return load(`${specifier.slice(2)}.ts`);
      throw new Error(`Unexpected runtime dependency: ${specifier}`);
    };
    vm.runInContext(`(function(require, module, exports) {\n${code}\n})`, context, { filename })(localRequire, module, module.exports);
    return module.exports;
  }
  return { load, calls, timers, advance, flush };
}

function request(body = "{}", { headers = {}, signal, method = "POST", authorized = true } = {}) {
  return new next.NextRequest("https://memory.invalid/api/fixture", {
    method,
    headers: { ...(authorized ? { authorization: "Bearer synthetic-workload" } : {}), ...headers },
    ...(method === "GET" ? {} : { body, duplex: "half" }),
    signal,
  });
}

function stream(chunks = [], { stall = false } = {}) {
  const state = { reads: 0, cancelled: false };
  let index = 0;
  const body = new ReadableStream({
    pull(controller) {
      state.reads++;
      if (index < chunks.length) controller.enqueue(typeof chunks[index] === "string" ? encoder.encode(chunks[index++]) : chunks[index++]);
      else if (!stall) controller.close();
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return { body, state };
}

const routes = [
  ["pandora", "search", 64 * 1024],
  ["pandora", "inspect", 16 * 1024],
  ["projectos", "search", 64 * 1024],
  ["pandora", "evidence-candidates", 16 * 1024],
  ["projectos", "evidence-candidates", 16 * 1024],
];
const routePath = (family, route) => `app/api/${family}/memory/${route}/route.ts`;
const clients = [
  ["pandora", "proxyPandoraMemoryRequest", 15_000],
  ["projectos", "proxyProjectOSMemoryRequest", 8_000],
];
const client = (h, family, name) => h.load(`lib/services/${family}-memory-bridge-client.ts`)[name];

for (const [family, route, limit] of routes) {
  test(`${family} ${route}: credential presence is required before reading the body`, async () => {
    const h = harness();
    const input = stream([], { stall: true });
    const response = await h.load(routePath(family, route)).POST(request(input.body, { authorized: false }));
    assert.equal(response.status, 401);
    assert.equal(input.state.reads, 0);
    assert.equal(h.calls.length, 0);
  });

  test(`${family} ${route}: declared and streamed byte overflow are rejected before dispatch`, async () => {
    for (const declared of [true, false]) {
      const h = harness();
      const input = stream(Array.from({ length: 20 }, () => new Uint8Array(limit / 2)));
      const response = await h.load(routePath(family, route)).POST(request(input.body, {
        headers: declared ? { "content-length": String(limit + 1) } : {},
      }));
      assert.equal(response.status, 413);
      assert.equal((await response.json()).error, "body_too_large");
      assert.equal(input.state.reads, declared ? 0 : 3);
      assert.equal(input.state.cancelled, true);
      assert.equal(h.calls.length, 0);
      assert.equal(h.timers.size, 0);
    }
  });

  test(`${family} ${route}: a stalled inbound body is cancelled after five seconds`, async () => {
    const h = harness();
    const input = stream([], { stall: true });
    const pending = h.load(routePath(family, route)).POST(request(input.body));
    await h.advance(5_000);
    const response = await pending;
    assert.equal(response.status, 408);
    assert.equal((await response.json()).error, "request_timeout");
    assert.equal(input.state.cancelled, true);
    assert.equal(h.calls.length, 0);
    assert.equal(h.timers.size, 0);
  });
}

test("invalid JSON, invalid UTF-8 and malformed Content-Length remain controlled predispatch errors", async () => {
  for (const [body, headers, code] of [
    ["[]", {}, "invalid_json"], ["broken", {}, "invalid_json"], ["null", {}, "invalid_json"],
    [new Uint8Array([0xc3, 0x28]), {}, "invalid_json"],
    ["{}", { "content-length": "-1" }, "invalid_content_length"],
  ]) {
    const h = harness();
    const response = await h.load(routePath("pandora", "evidence-candidates")).POST(request(body, { headers }));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, code);
    assert.equal(h.calls.length, 0);
  }
});

test("a split multibyte body at the exact byte cap is valid, and one extra byte is rejected", async () => {
  const h = harness();
  const helper = h.load("lib/http/bounded-transport.ts");
  const bytes = encoder.encode("é📦");
  const exact = stream([bytes.slice(0, 1), bytes.slice(1, 4), bytes.slice(4)]);
  const deadline = helper.createTransportDeadline(100);
  assert.equal(await helper.readBoundedText({ headers: new Headers(), body: exact.body }, 6, deadline.signal), "é📦");
  const overflow = stream([bytes, encoder.encode("x")]);
  await assert.rejects(helper.readBoundedText({ headers: new Headers(), body: overflow.body }, 6, deadline.signal), { code: "body_too_large" });
  assert.equal(overflow.state.cancelled, true);
  deadline.dispose();
  assert.equal(h.timers.size, 0);
});

test("fixed route actions, payload filtering and native/compatibility targets are preserved", async () => {
  const cases = [
    ["pandora", "search", "search", "xyefkykwuppbweabvvmk", "pandora-memory-search"],
    ["projectos", "search", "search", "ivmvufhcsezyhczzondn", "pandora-projectos-bridge"],
    ["pandora", "evidence-candidates", "submit_evidence_candidate", "xyefkykwuppbweabvvmk", "pandora-memory-evidence"],
    ["projectos", "evidence-candidates", "submit_legacy_evidence_candidate", "xyefkykwuppbweabvvmk", "pandora-memory-evidence"],
  ];
  for (const [family, route, action, project, fn] of cases) {
    const h = harness({ fetch: async () => json({ ok: true }) });
    const fields = route === "search"
      ? { namespace: "real_life", project_key: "memory", query: "scope", current_task: "inspect", action: "write", ignored: true }
      : { namespace: "real_life", project_key: "memory", summary: "Evidence 📦", idempotency_key: "fixture-idempotency" };
    const response = await h.load(routePath(family, route)).POST(request(JSON.stringify(fields), {
      headers: { "x-pandora-vercel-oidc": "dedicated-synthetic-workload" },
    }));
    assert.equal(response.status, 200);
    const { url, init } = h.calls[0];
    assert.equal(url, `https://${project}.supabase.co/functions/v1/${fn}`);
    assert.equal(init.headers["x-pandora-vercel-oidc"], "dedicated-synthetic-workload");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    const forwarded = JSON.parse(init.body);
    assert.equal(forwarded.action, action);
    assert.equal(forwarded.namespace, fields.namespace);
    assert.equal(forwarded.project_key, fields.project_key);
    if (route === "search") {
      assert.equal(forwarded.current_task, "inspect");
      assert.equal("ignored" in forwarded, false);
    } else assert.equal(forwarded.idempotency_key, fields.idempotency_key);
  }
});

test("evidence routes still reject unexpected fields instead of forwarding caller actions", async () => {
  for (const family of ["pandora", "projectos"]) {
    const h = harness();
    const response = await h.load(routePath(family, "evidence-candidates")).POST(request('{"action":"write"}'));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error, "unexpected_field");
    assert.equal(h.calls.length, 0);
  }
});

for (const [family, name, budget] of clients) {
  test(`${family} proxy: validated provider errors retain their status and machine code`, async () => {
    const result = { ok: false, error: "project_not_granted", reason: "scope_denied" };
    const h = harness({ fetch: async () => json(result, 403) });
    const response = await client(h, family, name)(request(), { action: "search" });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), result);
    assert.equal(h.calls.length, 1);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test(`${family} proxy: only safe reads retry a transient status`, async () => {
    for (const action of ["search", "health", ...(family === "pandora" ? ["read_candidate", "read_record"] : [])]) {
      const h = harness({ fetch: async (_url, _init, attempt) => attempt === 1
        ? json({ error: "temporarily_unavailable" }, 503) : json({ ok: true }) });
      const pending = client(h, family, name)(request(), { action });
      await h.advance(125);
      assert.equal((await pending).status, 200);
      assert.deepEqual(h.calls.map(call => call.at), [0, 125]);
      assert.equal(h.timers.size, 0);
    }
  });

  test(`${family} proxy: writes are never retried and report an unknown outcome on response loss`, async () => {
    for (const action of ["submit_evidence_candidate", "submit_legacy_evidence_candidate"]) {
      for (const failure of ["network", "server", "invalid-json", "html"]) {
        const h = harness({ fetch: async () => {
          if (failure === "network") throw new TypeError("synthetic network failure with private diagnostic");
          if (failure === "server") return json({ ok: false, error: "storage_unavailable" }, 503);
          return new Response(failure === "html" ? "<html>private diagnostic</html>" : "{broken private diagnostic", {
            headers: { "content-type": failure === "html" ? "text/html" : "application/json" },
          });
        } });
        const response = await client(h, family, name)(request(), { action });
        assert.equal(response.status, failure === "network" || failure === "server" ? 503 : 502);
        const result = await response.json();
        for (const [key, value] of Object.entries(unknownOutcome)) assert.equal(result[key], value);
        assert.equal(JSON.stringify(result).includes("private diagnostic"), false);
        assert.equal(h.calls.length, 1);
        assert.equal(h.timers.size, 0);
      }
    }
  });

  test(`${family} proxy: the deadline bounds a fetch that ignores cancellation, with no write replay`, async () => {
    let completeFetch;
    const h = harness({ fetch: () => new Promise(resolve => { completeFetch = resolve; }) });
    const pending = client(h, family, name)(request(), { action: "submit_evidence_candidate" });
    await h.advance(budget);
    const response = await pending;
    assert.equal(response.status, 504);
    assert.equal((await response.json()).outcome_unknown, true);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].init.signal.aborted, true);
    const late = stream(["{}"]);
    completeFetch(new Response(late.body, { headers: { "content-type": "application/json" } }));
    await h.flush();
    assert.equal(late.state.cancelled, true);
    assert.equal(h.timers.size, 0);
  });

  test(`${family} proxy: a stalled response body is cancelled at the same deadline`, async () => {
    const upstream = stream([], { stall: true });
    const h = harness({ fetch: async () => new Response(upstream.body, { headers: { "content-type": "application/json" } }) });
    const pending = client(h, family, name)(request(), { action: "search" });
    await h.advance(budget);
    const response = await pending;
    assert.equal(response.status, 504);
    assert.equal((await response.json()).outcome_unknown, undefined);
    assert.equal(upstream.state.cancelled, true);
    assert.equal(h.calls.length, 1);
    assert.equal(h.timers.size, 0);
  });

  test(`${family} proxy: declared/chunked response overflow is bounded and cancelled`, async () => {
    for (const declared of [true, false]) {
      const upstream = stream(Array.from({ length: 10 }, () => new Uint8Array(250_000)));
      const h = harness({ fetch: async () => new Response(upstream.body, {
        headers: { "content-type": "application/json", ...(declared ? { "content-length": "500001" } : {}) },
      }) });
      const response = await client(h, family, name)(request(), { action: "submit_evidence_candidate" });
      assert.equal(response.status, 502);
      const result = await response.json();
      assert.equal(result.error, "bridge_response_too_large");
      assert.equal(result.outcome_unknown, true);
      assert.equal(upstream.state.reads, declared ? 0 : 3);
      assert.equal(upstream.state.cancelled, true);
      assert.equal(h.calls.length, 1);
    }
  });

  test(`${family} proxy: cancellation distinguishes predispatch rejection from unknown write outcome`, async () => {
    for (const beforeDispatch of [true, false]) {
      const abort = new AbortController();
      const h = harness({ fetch: () => new Promise(() => {}) });
      if (beforeDispatch) abort.abort();
      const pending = client(h, family, name)(request("{}", { signal: abort.signal }), { action: "submit_evidence_candidate" });
      await h.flush();
      if (!beforeDispatch) abort.abort();
      const response = await pending;
      assert.equal(response.status, 408);
      assert.equal((await response.json()).outcome_unknown, beforeDispatch ? undefined : true);
      assert.equal(h.calls.length, beforeDispatch ? 0 : 1);
      assert.equal(h.timers.size, 0);
    }
  });
}

test("foreign or malformed bridge configuration fails before authentication can be forwarded", async () => {
  for (const [family, name] of clients) {
    const alternatePort = family === "pandora"
      ? "https://xyefkykwuppbweabvvmk.supabase.co:8443/functions/v1/pandora-memory-evidence"
      : "https://ivmvufhcsezyhczzondn.supabase.co:8443/functions/v1/pandora-projectos-bridge";
    for (const value of ["not-a-url", "https://foreign.invalid/functions/v1/redirect", alternatePort]) {
      const key = family === "pandora" ? "PANDORA_MEMORY_EVIDENCE_URL" : "PANDORA_MEMORY_PROJECTOS_BRIDGE_URL";
      const h = harness({ env: { [key]: value } });
      const response = await client(h, family, name)(request(), { action: "submit_evidence_candidate" });
      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), { ok: false, error: "bridge_misconfigured" });
      assert.equal(h.calls.length, 0);
    }
  }
});

test("the byte cap also covers actual serialized JSON after number expansion", async () => {
  const raw = `{"items":[${Array(50_000).fill("1e9").join(",")}]}`;
  assert.ok(encoder.encode(raw).length < 500_000);
  assert.ok(encoder.encode(JSON.stringify(JSON.parse(raw))).length > 500_000);
  const h = harness({ fetch: async () => new Response(raw, { headers: { "content-type": "application/json" } }) });
  const response = await client(h, "pandora", "proxyPandoraMemoryRequest")(request(), { action: "search" });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, "bridge_response_too_large");
  assert.equal(h.calls.length, 1);
});

const mcpRequest = (method, params, options) => request(JSON.stringify({ jsonrpc: "2.0", id: "fixture-rpc", method, params }), options);
const mcp = h => h.load("app/api/mcp/route.ts");

test("MCP rejects missing authorization without reading a body and retains discovery metadata", async () => {
  const h = harness();
  const input = stream([], { stall: true });
  const response = await mcp(h).POST(request(input.body, { authorized: false }));
  assert.equal(response.status, 401);
  assert.match(response.headers.get("www-authenticate"), /resource_metadata="https:\/\/memory.invalid\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
  assert.equal(input.state.reads, 0);
  assert.equal(h.calls.length, 0);
});

test("MCP keeps JSON-RPC, authorization, protocol and session headers on the existing configured target", async () => {
  const h = harness({ fetch: async () => json({ jsonrpc: "2.0", id: "fixture-rpc", result: { tools: [] } }, 200, { "mcp-session-id": "response-session" }) });
  const response = await mcp(h).POST(mcpRequest("tools/list", undefined, {
    headers: { "mcp-protocol-version": "2025-06-18", "mcp-session-id": "request-session" },
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("mcp-session-id"), "response-session");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).result, { tools: [] });
  const { url, init } = h.calls[0];
  assert.equal(url, "https://configured-memory.invalid/functions/v1/pandora-machine-gateway");
  assert.equal(init.headers.get("authorization"), "Bearer synthetic-workload");
  assert.equal(init.headers.get("mcp-protocol-version"), "2025-06-18");
  assert.equal(init.headers.get("mcp-session-id"), "request-session");
  assert.equal(init.redirect, "error");
});

test("MCP retains empty notification acknowledgements and upstream authorization challenges", async () => {
  for (const status of [202, 204]) {
    const h = harness({ fetch: async () => new Response(null, { status }) });
    const response = await mcp(h).POST(mcpRequest("notifications/initialized"));
    assert.equal(response.status, status);
    assert.equal(await response.text(), "");
  }
  const h = harness({ fetch: async () => json({ error: "unauthorized", reason: "invalid_bearer" }, 401, { "www-authenticate": 'Bearer realm="fixture"' }) });
  const response = await mcp(h).POST(mcpRequest("initialize"));
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("www-authenticate"), 'Bearer realm="fixture"');
  assert.equal((await response.json()).reason, "invalid_bearer");
  assert.equal(h.calls.length, 1);
});

test("MCP enforces streamed inbound limits and a body-read timeout before dispatch", async () => {
  for (const overflow of [true, false]) {
    const input = overflow ? stream([new Uint8Array(65_537)]) : stream([], { stall: true });
    const h = harness();
    const pending = mcp(h).POST(request(input.body));
    if (!overflow) await h.advance(5_000);
    const response = await pending;
    assert.equal(response.status, overflow ? 413 : 408);
    assert.equal(input.state.cancelled, true);
    assert.equal(h.calls.length, 0);
    assert.equal(h.timers.size, 0);
  }
});

test("MCP rejects malformed, HTML, empty and unexpected SSE upstream responses without relaying content", async () => {
  for (const [body, contentType] of [["{broken private diagnostic", "application/json"], ["<html>private diagnostic</html>", "text/html"], ["", "application/json"], ["data: private diagnostic\n\n", "text/event-stream"]]) {
    const h = harness({ fetch: async () => new Response(body, { headers: { "content-type": contentType } }) });
    const response = await mcp(h).POST(mcpRequest("tools/call", { name: "memory_record_verified_learning" }));
    assert.equal(response.status, 502);
    const result = await response.json();
    assert.equal(result.error.message, "invalid_mcp_response");
    assert.deepEqual(result.error.data, unknownOutcome);
    assert.equal(JSON.stringify(result).includes("private diagnostic"), false);
    assert.equal(h.calls.length, 1);
  }
});

test("MCP timeouts preserve a truthful unknown write outcome and never retry any method", async () => {
  for (const tool of ["memory_search", "memory_record_verified_learning", "future_tool"]) {
    const h = harness({ fetch: () => new Promise(() => {}) });
    const pending = mcp(h).POST(mcpRequest("tools/call", { name: tool }));
    await h.advance(15_000);
    const response = await pending;
    assert.equal(response.status, 504);
    const result = await response.json();
    assert.equal(result.id, "fixture-rpc");
    assert.equal(result.error.message, "mcp_timeout");
    assert.deepEqual(result.error.data, tool === "memory_search" ? undefined : unknownOutcome);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].init.signal.aborted, true);
    assert.equal(h.timers.size, 0);
  }
});

test("MCP bounds a stalled or oversized response body, and preserves upstream JSON-RPC errors", async () => {
  for (const overflow of [true, false]) {
    const upstream = overflow ? stream([new Uint8Array(500_001)]) : stream([], { stall: true });
    const h = harness({ fetch: async () => new Response(upstream.body, { headers: { "content-type": "application/json" } }) });
    const pending = mcp(h).POST(mcpRequest("tools/call", { name: "memory_record_verified_learning" }));
    if (!overflow) await h.advance(15_000);
    const response = await pending;
    assert.equal(response.status, overflow ? 502 : 504);
    assert.equal((await response.json()).error.data.outcome_unknown, true);
    assert.equal(upstream.state.cancelled, true);
    assert.equal(h.calls.length, 1);
  }
  const h = harness({ fetch: async () => json({ jsonrpc: "2.0", id: "fixture-rpc", error: { code: -32603, message: "storage_unavailable", data: { request_id: "fixture-request" } } }, 503) });
  const response = await mcp(h).POST(mcpRequest("tools/call", { name: "memory_record_verified_learning" }));
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.equal(result.error.code, -32603);
  assert.equal(result.error.message, "storage_unavailable");
  assert.deepEqual(result.error.data, { request_id: "fixture-request", ...unknownOutcome });
  assert.equal(h.calls.length, 1);
});

test("MCP treats HTTP 200 internal/server RPC write errors as unknown outcomes, preserving validation errors", async () => {
  for (const code of [-32603, -32000, -32602, -32601]) {
    for (const tool of ["memory_search", "memory_record_verified_learning"]) {
      const h = harness({ fetch: async () => json({ jsonrpc: "2.0", id: "fixture-rpc", error: { code, message: "bounded_error", data: "existing-error-detail" } }) });
      const response = await mcp(h).POST(mcpRequest("tools/call", { name: tool }));
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.error.code, code);
      assert.equal(result.error.message, "bounded_error");
      const uncertain = tool !== "memory_search" && (code === -32603 || code === -32000);
      assert.deepEqual(result.error.data, uncertain
        ? { upstream_error_data: "existing-error-detail", ...unknownOutcome }
        : "existing-error-detail");
      assert.equal(h.calls.length, 1);
      assert.equal(h.timers.size, 0);
    }
  }
});

test("exact inspection routes preserve references and verified provider diagnostics", async () => {
  for (const kind of ["candidate", "record"]) {
    const id = "33333333-3333-4333-8333-333333333333";
    const fingerprint = "a".repeat(64);
    const fields = {
      reference_kind: kind, namespace: "real_life", project_key: "memory",
      ...(kind === "candidate" ? { candidate_id: id, expected_fingerprint: fingerprint }
        : { record_id: id, expected_content_hash: fingerprint }),
    };
    const result = {
      ok: true, found: true, status: "pending_review", fingerprint,
      readback_verified: true, canonical_memory_written: false,
      retrieval_does_not_grant_authority: true,
    };
    const h = harness({ fetch: async () => json(result) });
    const response = await h.load(routePath("pandora", "inspect")).POST(request(JSON.stringify(fields)));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), result);
    const forwarded = JSON.parse(h.calls[0].init.body);
    assert.equal(forwarded.action, `read_${kind}`);
    assert.equal(forwarded[`${kind}_id`], id);
    assert.equal(forwarded.project_key, "memory");
    assert.equal("reference_kind" in forwarded, false);
    assert.equal(h.calls[0].url, "https://xyefkykwuppbweabvvmk.supabase.co/functions/v1/pandora-memory-search");
  }
});

test("exact inspection rejects mutation actions, mixed references and unknown variants before dispatch", async () => {
  for (const body of [
    { reference_kind: "history" },
    { reference_kind: "candidate", action: "submit_evidence_candidate" },
    { reference_kind: "candidate", record_id: "foreign" },
    { reference_kind: "record", candidate_id: "foreign" },
    { reference_kind: "record", can_approve: true },
  ]) {
    const h = harness();
    const response = await h.load(routePath("pandora", "inspect")).POST(request(JSON.stringify(body)));
    assert.equal(response.status, 400);
    assert.equal(h.calls.length, 0);
  }
});

test("exact inspection transient failure retries the same reference without declaring an unknown mutation", async () => {
  const body = { reference_kind: "candidate", namespace: "real_life", project_key: "memory", candidate_id: "33333333-3333-4333-8333-333333333333" };
  const h = harness({ fetch: async (_url, _init, attempt) => attempt === 1
    ? json({ ok: false, error: "storage_unavailable" }, 503)
    : json({ ok: true, found: true, status: "pending_review" }) });
  const pending = h.load(routePath("pandora", "inspect")).POST(request(JSON.stringify(body)));
  await h.advance(125);
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal("outcome_unknown" in await response.json(), false);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].init.body, h.calls[1].init.body);
  assert.equal(h.timers.size, 0);
});
