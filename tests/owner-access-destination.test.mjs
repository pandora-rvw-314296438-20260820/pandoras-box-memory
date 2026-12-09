import assert from "node:assert/strict";
import test from "node:test";
import { safeDestination } from "../lib/auth/safe-destination.ts";

const origin = "https://memory.example.test";

test("authentication keeps the exact consent request and same-origin destination", () => {
  const consent = "/oauth/consent?authorization_id=request%2B123";
  assert.equal(safeDestination(consent, origin), consent);
  assert.equal(safeDestination(`${origin}${consent}#permissions`, origin), `${consent}#permissions`);
  assert.equal(safeDestination("/account/../oauth/consent?authorization_id=123", origin), "/oauth/consent?authorization_id=123");
});

test("authentication rejects external and URL-normalization redirect escapes", () => {
  for (const destination of [
    "https://outside.example/",
    "http://memory.example.test/",
    "//outside.example/",
    "//memory.example.test/",
    "/\\outside.example/",
    "\\\\outside.example/",
    "/%5Coutside.example/",
    "/.//outside.example/",
    "/a/..//outside.example/",
    "/%2e//outside.example/",
    `${origin}//outside.example/`,
    "https://user:password@memory.example.test/",
    "javascript:alert(1)",
    "data:text/html,unsafe",
    "\nhttps://outside.example/",
    "/oauth/consent\r\nLocation:https://outside.example/",
    "/oauth/consent%0d%0aLocation:unsafe",
  ]) assert.equal(safeDestination(destination, origin), "/", destination);
});

test("missing or invalid destination inputs fail safely", () => {
  assert.equal(safeDestination(null, origin), "/");
  assert.equal(safeDestination("", origin), "/");
  assert.equal(safeDestination(" /oauth/consent", origin), "/");
  assert.equal(safeDestination("/" + "x".repeat(4_096), origin), "/");
  assert.equal(safeDestination("/oauth/consent", "not a URL"), "/");
});
