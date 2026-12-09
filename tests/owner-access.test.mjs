import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function loadHelper(path, dependencies = {}) {
  const compiled = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true,
  });
  assert.equal(compiled.diagnostics.filter(item => item.category === ts.DiagnosticCategory.Error).length, 0);
  const exports = {};
  vm.runInNewContext(compiled.outputText, {
    exports, URL, setTimeout, clearTimeout,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected helper dependency: ${name}`);
      return dependencies[name];
    },
  });
  return exports;
}

const destination = loadHelper("lib/auth/safe-destination.ts");
const {
  callbackErrorMessage, isMissingSession, requestOwnerSignIn,
  withOwnerDeadline, authorizationDetails, authorizationRedirect, requestAuthorizationDecision,
} = loadHelper("lib/auth/owner-access.ts", { "./safe-destination": destination });

const origin = "https://memory.example.test";
const consent = "/oauth/consent?authorization_id=request%2B123";

test("callback errors are readable and never echo arbitrary query data", () => {
  assert.equal(callbackErrorMessage(null), null);
  assert.match(callbackErrorMessage("magic_link_verification_failed"), /fresh email/);
  assert.match(callbackErrorMessage("auth_unavailable"), /temporarily unavailable/);
  assert.doesNotMatch(callbackErrorMessage("untrusted diagnostic from URL"), /untrusted diagnostic/);
});

test("absent sessions are distinguished from unavailable auth service", () => {
  assert.equal(isMissingSession({ name: "AuthSessionMissingError" }), true);
  assert.equal(isMissingSession({ code: "session_not_found" }), true);
  assert.equal(isMissingSession({ status: 401 }), true);
  assert.equal(isMissingSession({ status: 503, message: "unavailable" }), false);
  assert.equal(isMissingSession(new Error("network failure")), false);
});

test("sign-in preserves the consent target, normalizes email, and prohibits account creation", async () => {
  const calls = [];
  const auth = { async signInWithOtp(input) { calls.push(input); return { error: null }; } };
  const result = await requestOwnerSignIn(auth, { email: " Owner@Example.Test ", next: consent, origin });
  assert.equal(result.ok, true);
  assert.equal(result.email, "owner@example.test");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.shouldCreateUser, false);
  const callback = new URL(calls[0].options.emailRedirectTo);
  assert.equal(callback.origin, origin);
  assert.equal(callback.pathname, "/auth/confirm");
  assert.equal(callback.searchParams.get("next"), consent);
});

test("sign-in cannot turn a hostile return target into an off-site email callback", async () => {
  let requested;
  await requestOwnerSignIn({ async signInWithOtp(input) { requested = input; return { error: null }; } }, {
    email: "owner@example.test", next: "/\\outside.example", origin,
  });
  assert.equal(new URL(requested.options.emailRedirectTo).searchParams.get("next"), "/");
});

test("invalid email does not trigger an auth request", async () => {
  let calls = 0;
  const result = await requestOwnerSignIn({ async signInWithOtp() { calls++; return { error: null }; } }, {
    email: "invalid", next: consent, origin,
  });
  assert.equal(result.ok, false);
  assert.equal(calls, 0);
});

test("rate-limit errors are sanitized and never retried by the helper", async () => {
  let calls = 0;
  const result = await requestOwnerSignIn({ async signInWithOtp() {
    calls++;
    return { error: { status: 429, message: "untrusted diagnostic" } };
  } }, { email: "owner@example.test", next: consent, origin });
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.rateLimited, true);
  assert.doesNotMatch(result.message, /untrusted diagnostic/);
});

test("thrown email transport failures stay uncertain and do not send a duplicate", async () => {
  let calls = 0;
  const result = await requestOwnerSignIn({ async signInWithOtp() { calls++; throw new Error("network"); } }, {
    email: "owner@example.test", next: consent, origin,
  });
  assert.equal(result.ok, false);
  assert.equal(result.uncertain, true);
  assert.equal(calls, 1);
  assert.match(result.message, /Check your inbox/);
});

test("returned transport and server errors are uncertain even when the SDK does not throw", async () => {
  for (const error of [{ status: 503 }, { name: "AuthRetryableFetchError", status: 0 }]) {
    let calls = 0;
    const result = await requestOwnerSignIn({ async signInWithOtp() { calls++; return { error }; } }, {
      email: "owner@example.test", next: consent, origin,
    });
    assert.equal(result.ok, false);
    assert.equal(result.uncertain, true);
    assert.equal(calls, 1);
  }
});

test("a stalled auth call cannot keep the UI waiting indefinitely", async () => {
  assert.equal(await withOwnerDeadline(Promise.resolve("ready"), 20), "ready");
  await assert.rejects(withOwnerDeadline(new Promise(() => {}), 5), /owner_access_timeout/);
});

test("consent details must match the exact requested authorization", () => {
  const details = {
    authorization_id: "request-1", redirect_uri: "https://client.example/return",
    scope: "openid memory:read", client: { name: "Fixture application", id: "client-1" },
    ignored_diagnostic: "not a UI field",
  };
  assert.equal(authorizationDetails(details, "request-2"), null);
  const normalized = authorizationDetails(details, "request-1");
  assert.equal(normalized.scope, details.scope);
  assert.equal(normalized.client.name, "Fixture application");
  assert.equal(Object.hasOwn(normalized, "ignored_diagnostic"), false);
});

test("consent only follows a safe provider-returned URL, not scope or client fields", () => {
  assert.equal(authorizationRedirect({ redirect_url: "https://client.example/return?code=fixture" }), "https://client.example/return?code=fixture");
  assert.equal(authorizationRedirect({ redirect_url: "http://localhost:3000/return" }), "http://localhost:3000/return");
  for (const redirect_url of ["javascript:alert(1)", "data:text/html,unsafe", "https://user:password@client.example/", "http://outside.example/"]) {
    assert.equal(authorizationRedirect({ redirect_url }), null);
  }
  assert.equal(authorizationRedirect({ redirect_uri: "https://client.example/return" }), null);
});

test("approve and deny suppress SDK navigation until the returned URL is validated", async () => {
  for (const decision of ["approve", "deny"]) {
    const calls = [];
    const client = Object.fromEntries(["approve", "deny"].map(choice => [`${choice}Authorization`, async (id, options) => {
      calls.push({ choice, id, options });
      assert.equal(options.skipBrowserRedirect, true);
      return { data: { redirect_url: "https://client.example/return" }, error: null };
    }]));
    const result = await requestAuthorizationDecision(client, "request-1", decision);
    assert.equal(result.ok, true);
    assert.equal(result.redirect, "https://client.example/return");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].choice, decision);
    assert.equal(calls[0].id, "request-1");
  }
});

test("an uncertain consent decision or invalid provider redirect is not retried or navigated", async () => {
  for (const response of [{ data: { redirect_url: "javascript:alert(1)" }, error: null }, { data: null, error: { status: 503 } }]) {
    let calls = 0;
    const result = await requestAuthorizationDecision({
      async approveAuthorization() { calls++; return response; },
      async denyAuthorization() { throw new Error("unexpected deny"); },
    }, "request-1", "approve");
    assert.equal(result.ok, false);
    assert.equal(calls, 1);
  }
});
