import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

// Auth responses are synthetic and intercepted before network access. This
// exercises the built UI and the installed Supabase SDK, not live accounts.
const port = Number(process.env.PANDORA_TEST_PORT || 3018);
const origin = `http://127.0.0.1:${port}`;
const output = path.resolve(process.env.PANDORA_BROWSER_OUTPUT || "test-results/owner-access");
await mkdir(output, { recursive: true });
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_ci_placeholder" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { serverLog = (serverLog + chunk).slice(-20_000); });
let browser;
const results = [];
const errors = [];
const user = { id: "11111111-1111-4111-8111-111111111111", aud: "authenticated", role: "authenticated", email: "owner@example.test", app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };

async function ready() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Fixture server exited: ${serverLog}`);
    try { if ((await fetch(origin)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Fixture server did not start: ${serverLog}`);
}

async function fixture({ signedIn = false, mode = "success", mobile = false, long = false } = {}) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 }, reducedMotion: "reduce" });
  const state = { mode, calls: [], pageErrors: [] };
  if (signedIn) {
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
    const accessToken = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, aud: "authenticated", role: "authenticated", exp: expiry, iat: expiry - 3600 })}.fixture-signature`;
    const session = { access_token: accessToken, refresh_token: "fixture-refresh-only", token_type: "bearer", expires_in: 3600, expires_at: expiry, user };
    await context.addCookies([{ name: "sb-example-auth-token", value: `base64-${encode(session)}`, url: origin, sameSite: "Lax" }]);
  }
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.hostname === "client.example.test") return route.fulfill({ status: 200, contentType: "text/html", body: "<title>Fixture application return</title><h1>Fixture application return</h1>" });
    if (url.hostname !== "example.supabase.co") return route.abort("blockedbyclient");
    const method = route.request().method();
    const body = route.request().postData() ? route.request().postDataJSON() : null;
    state.calls.push({ path: url.pathname, method, body, redirect: url.searchParams.get("redirect_to") });
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname === "/auth/v1/user") return state.mode === "session_error" ? json({ code: "service_unavailable", msg: "private diagnostic" }, 503) : json(user);
    if (url.pathname === "/auth/v1/logout") return route.fulfill({ status: 204 });
    if (url.pathname === "/auth/v1/otp") {
      if (state.mode === "rate_limit") return json({ code: "over_email_send_rate_limit", msg: "private diagnostic" }, 429);
      if (state.mode === "email_error") return json({ code: "unexpected_failure", msg: "private diagnostic" }, 503);
      return json({});
    }
    if (url.pathname === "/auth/v1/oauth/authorizations/fixture-request") {
      return json({
        authorization_id: state.mode === "mismatched_request" ? "different-request" : "fixture-request",
        redirect_uri: long ? `https://client.example.test/${"long-return-path".repeat(20)}` : "https://client.example.test/return",
        scope: long ? `openid memory:read ${"a".repeat(140)}` : "openid memory:read",
        client: { id: "fixture-client", name: long ? `Pandora ${"long client name ".repeat(12)}` : "Pandora fixture assistant" },
      });
    }
    if (url.pathname === "/auth/v1/oauth/authorizations/fixture-request/consent") {
      if (state.mode === "decision_error") return json({ code: "unexpected_failure", msg: "private diagnostic" }, 503);
      if (state.mode === "unsafe_redirect") return json({ redirect_url: "javascript:document.title='unsafe-navigation'" });
      return json({ redirect_url: `https://client.example.test/return?${body.action === "deny" ? "error=access_denied" : "code=fixture"}` });
    }
    throw new Error(`Unexpected fixture auth request: ${method} ${url.pathname}`);
  });
  const page = await context.newPage();
  page.on("pageerror", error => state.pageErrors.push(error.message));
  return { context, page, state };
}

async function check(name, run) {
  try { await run(); results.push({ name, status: "passed" }); console.log(`PASS ${name}`); }
  catch (error) { results.push({ name, status: "failed", error: error.message }); errors.push(error); console.error(`FAIL ${name}: ${error.message}`); }
}

async function noOverflow(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "horizontal overflow");
}

try {
  await ready();
  browser = await chromium.launch({ headless: true, ...(process.env.PANDORA_BROWSER_EXECUTABLE ? { executablePath: process.env.PANDORA_BROWSER_EXECUTABLE } : {}), args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  await check("signed-out home, keyboard navigation and desktop layout", async () => {
    const { context, page, state } = await fixture();
    try {
      await page.goto(origin);
      await page.getByRole("link", { name: "Sign in to Pandora" }).waitFor();
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.textContent), "Skip to content");
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate(() => document.activeElement.tagName), "MAIN");
      await noOverflow(page);
      await page.evaluate(() => document.activeElement.blur());
      await page.screenshot({ path: path.join(output, "home-desktop.png"), fullPage: true });
      await page.getByRole("link", { name: "Sign in to Pandora" }).click();
      await page.waitForURL("**/auth/login");
      assert.deepEqual(state.pageErrors, []);
    } finally { await context.close(); }
  });
  await check("email request preserves exact consent, disables account creation and prevents duplicates", async () => {
    const { context, page, state } = await fixture({ mobile: true });
    try {
      const next = "/oauth/consent?authorization_id=fixture-request";
      await page.goto(`${origin}/auth/login?next=${encodeURIComponent(next)}&error=untrusted-URL-diagnostic`);
      assert.equal(await page.getByText("untrusted-URL-diagnostic", { exact: false }).count(), 0);
      await page.getByLabel("Email address", { exact: true }).fill("owner@example.test");
      await page.getByRole("button", { name: "Send sign-in link" }).click();
      await page.getByRole("heading", { name: "Check your email." }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Email request paused" }).isDisabled(), true);
      const calls = state.calls.filter(call => call.path === "/auth/v1/otp");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].body.create_user, false);
      assert.equal(new URL(calls[0].redirect).searchParams.get("next"), next);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, "login-mobile.png"), fullPage: true });
      assert.deepEqual(state.pageErrors, []);
    } finally { await context.close(); }
  });
  for (const mode of ["rate_limit", "email_error"]) await check(`email ${mode} preserves input and does not automatically repeat`, async () => {
    const { context, page, state } = await fixture({ mode });
    try {
      await page.goto(`${origin}/auth/login`);
      await page.getByLabel("Email address", { exact: true }).fill("owner@example.test");
      await page.getByRole("button", { name: "Send sign-in link" }).click();
      await page.getByRole("button", { name: "Email request paused" }).waitFor();
      assert.equal(await page.getByLabel("Email address", { exact: true }).inputValue(), "owner@example.test");
      assert.equal(state.calls.filter(call => call.path === "/auth/v1/otp").length, 1);
      assert.equal(await page.getByText("private diagnostic", { exact: false }).count(), 0);
      assert.deepEqual(state.pageErrors, []);
    } finally { await context.close(); }
  });
  await check("verified fixture session and device-scoped sign-out", async () => {
    const { context, page, state } = await fixture({ signedIn: true });
    try {
      await page.goto(origin);
      await page.getByRole("heading", { name: "You’re signed in." }).waitFor();
      await page.getByRole("button", { name: "Sign out on this device" }).click();
      await page.getByRole("link", { name: "Sign in to Pandora" }).waitFor();
      assert.equal(state.calls.filter(call => call.path === "/auth/v1/logout").length, 1);
      assert.deepEqual(state.pageErrors, []);
    } finally { await context.close(); }
  });
  await check("missing consent request and signed-out consent preserve their states", async () => {
    const { context, page } = await fixture();
    try {
      await page.goto(`${origin}/oauth/consent`);
      await page.getByRole("heading", { name: "Start with a request." }).waitFor();
      await page.goto(`${origin}/oauth/consent?authorization_id=fixture-request`);
      await page.waitForURL("**/auth/login?next=*");
      assert.equal(new URL(page.url()).searchParams.get("next"), "/oauth/consent?authorization_id=fixture-request");
    } finally { await context.close(); }
  });
  await check("mobile consent, long evidence labels and both decision controls", async () => {
    const { context, page, state } = await fixture({ signedIn: true, mobile: true, long: true });
    try {
      await page.goto(`${origin}/oauth/consent?authorization_id=fixture-request`);
      await page.getByRole("button", { name: "Approve access" }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Deny access" }).isEnabled(), true);
      await noOverflow(page);
      await page.screenshot({ path: path.join(output, "consent-mobile-long.png"), fullPage: true });
      await page.setViewportSize({ width: 320, height: 740 });
      await noOverflow(page);
      assert.deepEqual(state.pageErrors, []);
    } finally { await context.close(); }
  });
  for (const choice of ["Approve access", "Deny access"]) await check(`${choice} follows the validated provider return`, async () => {
    const { context, page, state } = await fixture({ signedIn: true });
    try {
      await page.goto(`${origin}/oauth/consent?authorization_id=fixture-request`);
      await page.getByRole("button", { name: choice }).click();
      await page.waitForURL("https://client.example.test/return?*");
      const calls = state.calls.filter(call => call.path.endsWith("/consent"));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].body.action, choice.startsWith("Approve") ? "approve" : "deny");
      assert.deepEqual(state.pageErrors, []);
    } finally { await context.close(); }
  });
  for (const mode of ["decision_error", "unsafe_redirect"]) await check(`${mode} cannot report success or repeat consent without readback`, async () => {
    const { context, page, state } = await fixture({ signedIn: true, mode });
    try {
      await page.goto(`${origin}/oauth/consent?authorization_id=fixture-request`);
      await page.getByRole("button", { name: "Approve access" }).click();
      await page.getByRole("button", { name: "Check request again" }).waitFor();
      assert.equal(new URL(page.url()).origin, origin);
      assert.equal(await page.getByRole("button", { name: "Approve access" }).count(), 0);
      assert.equal(state.calls.filter(call => call.path.endsWith("/consent")).length, 1);
      state.mode = "success";
      await page.getByRole("button", { name: "Check request again" }).click();
      await page.getByRole("button", { name: "Approve access" }).waitFor();
      assert.equal(state.calls.filter(call => call.path.endsWith("/consent")).length, 1);
      assert.deepEqual(state.pageErrors, []);
    } finally { await context.close(); }
  });
  await check("mismatched authorization details never expose a decision button", async () => {
    const { context, page } = await fixture({ signedIn: true, mode: "mismatched_request" });
    try {
      await page.goto(`${origin}/oauth/consent?authorization_id=fixture-request`);
      await page.getByRole("button", { name: "Check request again" }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Approve access" }).count(), 0);
    } finally { await context.close(); }
  });
} finally {
  const browserVersion = browser?.version() ?? null;
  await browser?.close();
  server.kill("SIGTERM");
  await writeFile(path.join(output, "results.json"), JSON.stringify({ fixtureOnly: true, liveAuthenticationVerified: false, browserVersion, results }, null, 2) + "\n");
}
if (errors.length) process.exitCode = 1;
