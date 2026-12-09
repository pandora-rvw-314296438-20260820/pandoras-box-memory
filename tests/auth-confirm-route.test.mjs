import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { safeDestination } from "../lib/auth/safe-destination.ts";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");
const source = readFileSync("app/auth/confirm/route.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function handler(auth, unavailable = false) {
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, URL, Set,
    require(name) {
      if (name === "next/server") return require(name);
      if (name === "@/lib/auth/safe-destination") return { safeDestination };
      if (name === "@/lib/supabase/server") return {
        async createSupabaseServerClient() {
          if (unavailable) throw new Error("private provider diagnostic");
          return { auth };
        },
      };
      throw new Error(`Unexpected dependency ${name}`);
    },
  });
  return exports.GET;
}

const origin = "https://memory.example.test";
const request = (params) => new NextRequest(`${origin}/auth/confirm?${new URLSearchParams(params)}`);

test("PKCE callback preserves the exact same-origin authorization destination", async () => {
  let code;
  const GET = handler({ async exchangeCodeForSession(value) { code = value; return { error: null }; } });
  const next = "/oauth/consent?authorization_id=request%2B123";
  const response = await GET(request({ code: "fixture-code", next }));
  assert.equal(code, "fixture-code");
  assert.equal(response.status, 307);
  assert.equal(response.headers.get("location"), origin + next);
});

test("successful callback cannot redirect off origin through slash-backslash normalization", async () => {
  const GET = handler({ async exchangeCodeForSession() { return { error: null }; } });
  for (const next of [
    "/\\outside.example", "//outside.example", "https://outside.example/", "/%5coutside.example",
    "/.//outside.example", "/a/..//outside.example", "/%2e//outside.example",
    `${origin}//outside.example`,
  ]) {
    const response = await GET(request({ code: "fixture-code", next }));
    assert.equal(response.headers.get("location"), `${origin}/`);
  }
});

test("failed or unavailable authentication preserves only a safe retry destination", async () => {
  for (const unavailable of [false, true]) {
    const GET = handler({ async exchangeCodeForSession() { return { error: new Error("private provider diagnostic") }; } }, unavailable);
    const response = await GET(request({ code: "fixture-code", next: "/oauth/consent?authorization_id=fixture" }));
    const destination = new URL(response.headers.get("location"));
    assert.equal(destination.origin, origin);
    assert.equal(destination.pathname, "/auth/login");
    assert.equal(destination.searchParams.get("next"), "/oauth/consent?authorization_id=fixture");
    assert.equal(destination.searchParams.get("error"), unavailable ? "auth_unavailable" : "pkce_exchange_failed");
    assert.equal(destination.toString().includes("private"), false);
  }
});

test("email-link callback verifies the supplied hash and rejects unsupported callback types", async () => {
  const calls = [];
  const GET = handler({ async verifyOtp(value) { calls.push(value); return { error: null }; } });
  const response = await GET(request({ token_hash: "fixture-hash", type: "magiclink", next: "/" }));
  assert.equal(response.headers.get("location"), `${origin}/`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].token_hash, "fixture-hash");
  assert.equal(calls[0].type, "email");
  const invalid = await GET(request({ token_hash: "fixture-hash", type: "recovery" }));
  assert.equal(new URL(invalid.headers.get("location")).searchParams.get("error"), "invalid_auth_callback");
  assert.equal(calls.length, 1);
});
