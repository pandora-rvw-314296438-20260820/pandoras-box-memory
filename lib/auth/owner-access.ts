import { safeDestination } from "./safe-destination";

type SafeAuthError = { status?: unknown; code?: unknown; name?: unknown };

export function isMissingSession(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as SafeAuthError;
  return value.name === "AuthSessionMissingError" || value.status === 401 ||
    ["session_not_found", "refresh_token_not_found", "bad_jwt", "jwt_expired"].includes(String(value.code ?? ""));
}

export function callbackErrorMessage(code: string | null): string | null {
  if (!code) return null;
  if (code === "auth_unavailable") return "Sign-in is temporarily unavailable. Try again in a moment.";
  if (["pkce_exchange_failed", "magic_link_verification_failed", "invalid_auth_callback"].includes(code)) {
    return "This sign-in link could not be completed. Request a fresh email and open its link once.";
  }
  return "Sign-in could not be completed. Request a fresh email to continue.";
}

/** Bound waiting in the UI; never retries an email or authorization decision. */
export async function withOwnerDeadline<T>(operation: Promise<T>, timeoutMs = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("owner_access_timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type SignInClient = {
  signInWithOtp: (input: {
    email: string;
    options: { shouldCreateUser: false; emailRedirectTo: string };
  }) => Promise<{ error: unknown }>;
};

export type SignInResult =
  | { ok: true; email: string }
  | { ok: false; message: string; uncertain: boolean; rateLimited: boolean };

export async function requestOwnerSignIn(
  auth: SignInClient,
  input: { email: string; next: string | null; origin: string },
): Promise<SignInResult> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, message: "Enter a valid email address.", uncertain: false, rateLimited: false };
  }

  try {
    const callback = new URL("/auth/confirm", input.origin);
    callback.searchParams.set("next", safeDestination(input.next, input.origin));
    const { error } = await withOwnerDeadline(auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false, emailRedirectTo: callback.toString() },
    }));
    if (error) {
      const value = typeof error === "object" ? error as SafeAuthError : {};
      const rateLimited = value.status === 429;
      const uncertain = !rateLimited && (value.name === "AuthRetryableFetchError" ||
        typeof value.status !== "number" || value.status === 0 || value.status >= 500);
      return {
        ok: false,
        message: rateLimited
          ? "A sign-in email was requested too recently. Check your inbox and wait before requesting another."
          : uncertain
          ? "We could not confirm the email request. Check your inbox before trying again."
          : "The sign-in email could not be requested. Check the address and try again.",
        uncertain,
        rateLimited,
      };
    }
    return { ok: true, email };
  } catch {
    return {
      ok: false,
      message: "We could not confirm the email request. Check your inbox before trying again.",
      uncertain: true,
      rateLimited: false,
    };
  }
}

export type AuthorizationDetails = {
  authorization_id: string;
  redirect_uri?: string;
  scope?: string;
  client?: { id?: string; name?: string; uri?: string };
};

export function authorizationDetails(value: unknown, expectedId: string): AuthorizationDetails | null {
  if (!value || typeof value !== "object") return null;
  const details = value as Record<string, unknown>;
  if (details.authorization_id !== expectedId) return null;
  const client = details.client && typeof details.client === "object" ? details.client as Record<string, unknown> : null;
  return {
    authorization_id: expectedId,
    redirect_uri: typeof details.redirect_uri === "string" ? details.redirect_uri : undefined,
    scope: typeof details.scope === "string" ? details.scope : undefined,
    client: client ? {
      id: typeof client.id === "string" ? client.id : undefined,
      name: typeof client.name === "string" ? client.name : undefined,
      uri: typeof client.uri === "string" ? client.uri : undefined,
    } : undefined,
  };
}

/** Redirects come only from the authenticated Supabase authorization response. */
export function authorizationRedirect(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const redirect = (value as { redirect_url?: unknown }).redirect_url;
  if (typeof redirect !== "string") return null;
  try {
    const url = new URL(redirect);
    if (url.username || url.password) return null;
    if (url.protocol === "https:") return url.toString();
    if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return url.toString();
  } catch {}
  return null;
}

type ConsentClient = {
  approveAuthorization: (id: string, options: { skipBrowserRedirect: true }) => Promise<{ data: unknown; error: unknown }>;
  denyAuthorization: (id: string, options: { skipBrowserRedirect: true }) => Promise<{ data: unknown; error: unknown }>;
};

export async function requestAuthorizationDecision(
  client: ConsentClient,
  authorizationId: string,
  decision: "approve" | "deny",
): Promise<{ ok: true; redirect: string } | { ok: false }> {
  try {
    // The SDK otherwise navigates before the caller can validate the response.
    const options = { skipBrowserRedirect: true } as const;
    const operation = decision === "approve"
      ? client.approveAuthorization(authorizationId, options)
      : client.denyAuthorization(authorizationId, options);
    const { data, error } = await withOwnerDeadline(operation);
    const redirect = authorizationRedirect(data);
    return !error && redirect ? { ok: true, redirect } : { ok: false };
  } catch {
    return { ok: false };
  }
}
