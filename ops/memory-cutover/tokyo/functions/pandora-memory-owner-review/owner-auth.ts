import {
  cancelTransportBody,
  createTransportDeadline,
  readJsonResponse,
  runTransport,
  TransportBoundaryError,
  workloadToken,
} from "./bounded-transport.ts";
import { validVerifiedOwner, type VerifiedOwner } from "./contract.ts";

export const OWNER_AUTH_URL =
  "https://ezevdupejriywcwqaskl.supabase.co/functions/v1/pandora-memory-owner-auth";
export function ownerAuthorization(request: Request): string | null {
  const value = request.headers.get("x-pandora-owner-authorization")?.trim();
  return value && value.length <= 8192 &&
      /^Bearer [A-Za-z0-9._~+/-]+=*$/i.test(value)
    ? value
    : null;
}
export type OwnerVerification = { ok: true; owner: VerifiedOwner } | {
  ok: false;
  status: number;
  error: string;
};

/** The human bearer is independently verified by the fixed Auth authority. No
 * identity is decoded, accepted from JSON, or inferred from the workload here. */
export async function verifyOwnerAuthorization(
  request: Request,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<OwnerVerification> {
  const workload = workloadToken(request);
  const human = ownerAuthorization(request);
  if (!workload || workload.length > 8192 || !human) {
    return { ok: false, status: 401, error: "owner_identity_required" };
  }
  const deadline = createTransportDeadline(11_000, signal);
  try {
    const response = await runTransport(
      () =>
        fetcher(OWNER_AUTH_URL, {
          method: "POST",
          cache: "no-store",
          redirect: "error",
          headers: {
            authorization: `Bearer ${workload}`,
            "x-pandora-owner-authorization": human,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: "{}",
          signal: deadline.signal,
        }),
      deadline.signal,
      cancelTransportBody,
    );
    const body = await readJsonResponse(response, 4096, deadline.signal);
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        status: response.status,
        error: "owner_identity_not_allowed",
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        status: 503,
        error: "owner_verification_unavailable",
      };
    }
    if (!validVerifiedOwner(body)) {
      return { ok: false, status: 503, error: "owner_verification_invalid" };
    }
    return { ok: true, owner: body };
  } catch (error) {
    return {
      ok: false,
      status: error instanceof TransportBoundaryError &&
          error.code === "transport_timeout"
        ? 504
        : 503,
      error: "owner_verification_unavailable",
    };
  } finally {
    deadline.dispose();
  }
}
