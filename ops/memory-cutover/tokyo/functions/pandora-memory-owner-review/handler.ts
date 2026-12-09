import {
  createTransportDeadline,
  readRequestJson,
  requestBodyErrorResponse,
  runTransport,
  TransportBoundaryError,
  transportJsonResponse,
  UNKNOWN_MUTATION_OUTCOME,
  workloadToken,
} from "./bounded-transport.ts";
import {
  isRecord,
  type OwnerRequest,
  parseOwnerRequest,
  type Principal,
  type ResolvedOwnerScope,
  SCHEMA_VERSION,
  validOwnerReceipt,
  validOwnerSnapshot,
  validResolvedScope,
  validVerifiedOwner,
  type VerifiedOwner,
} from "./contract.ts";
import {
  ownerAuthorization,
  type OwnerVerification,
  verifyOwnerAuthorization,
} from "./owner-auth.ts";

type Authorization = { ok: true; principal: Principal } | {
  ok: false;
  error: Response;
};
type ClientResult = {
  data: unknown;
  scope: ResolvedOwnerScope | null;
  error: { code: string } | null;
  mutationDispatched: boolean;
};
type OwnerClient = {
  from: (table: string) => any;
  execute: (
    input: OwnerRequest,
    principal: Principal,
    owner: VerifiedOwner,
    signal?: AbortSignal,
  ) => Promise<ClientResult>;
};
const respond = transportJsonResponse;
const databaseFailure = (code: string) => {
  if (["42501", "OWNER_SCOPE_DENIED", "OWNER_IDENTITY_DENIED"].includes(code)) {
    return { status: 403, error: "owner_review_not_allowed", definitive: true };
  }
  if (code === "22023" || code === "OWNER_REQUEST_INVALID") {
    return { status: 400, error: "owner_review_invalid", definitive: true };
  }
  if (code === "23505") {
    return { status: 409, error: "owner_review_conflict", definitive: true };
  }
  if (code === "40001") {
    return { status: 409, error: "owner_review_stale", definitive: true };
  }
  if (code === "55000") {
    return { status: 409, error: "owner_review_closed", definitive: true };
  }
  return {
    status: code === "57014" ? 504 : 503,
    error: "owner_review_unavailable",
    definitive: false,
  };
};

export function createOwnerReviewEndpoint(
  { authorize, client, verifyOwner = verifyOwnerAuthorization }: {
    authorize: (
      request: Request,
      client: OwnerClient,
    ) => Promise<Authorization>;
    client: OwnerClient;
    verifyOwner?: (
      request: Request,
      signal: AbortSignal,
    ) => Promise<OwnerVerification>;
  },
) {
  return async (request: Request) => {
    if (request.method !== "POST") {
      return respond({ ok: false, error: "method_not_allowed" }, 405, {
        allow: "POST",
      });
    }
    if (request.headers.has("origin") || new URL(request.url).search) {
      return respond({ ok: false, error: "invalid_request" }, 400);
    }
    const workload = workloadToken(request);
    if (!workload || workload.length > 8192) {
      return respond({ ok: false, error: "unauthorized" }, 401);
    }
    if (!ownerAuthorization(request)) {
      return respond({ ok: false, error: "owner_identity_required" }, 401);
    }
    if (
      request.headers.get("content-type")?.split(";")[0].trim()
        .toLowerCase() !== "application/json"
    ) return respond({ ok: false, error: "invalid_content_type" }, 415);
    const deadline = createTransportDeadline(24_000, request.signal);
    let reviewStarted = false;
    try {
      let body;
      try {
        body = await readRequestJson(request, 16 * 1024, deadline.signal);
      } catch (error) {
        return requestBodyErrorResponse(error);
      }
      const input = parseOwnerRequest(body);
      if (!input) {
        return respond({ ok: false, error: "owner_request_invalid" }, 400);
      }
      const authorized = await runTransport(
        () => authorize(request, client),
        deadline.signal,
      );
      if (!authorized.ok) return authorized.error;
      const principal = authorized.principal;
      if (
        !principal.is_active ||
        !principal.allowed_namespaces.includes(input.namespace) ||
        !principal.scopes.includes("memory:read") ||
        (input.action !== "read_review_receipt" &&
          !principal.scopes.includes("memory:write"))
      ) return respond({ ok: false, error: "owner_scope_not_allowed" }, 403);
      const verification = await runTransport(
        () => verifyOwner(request, deadline.signal),
        deadline.signal,
      );
      if (!verification.ok) {
        return respond(
          { ok: false, error: verification.error },
          verification.status,
        );
      }
      if (!validVerifiedOwner(verification.owner)) {
        return respond({ ok: false, error: "owner_verification_invalid" }, 503);
      }
      reviewStarted = input.action === "review_candidate";
      const result = await runTransport(
        () =>
          client.execute(input, principal, verification.owner, deadline.signal),
        deadline.signal,
      );
      if (result.error) {
        const failure = databaseFailure(result.error.code);
        return respond({
          ok: false,
          error: failure.error,
          ...(!failure.definitive && result.mutationDispatched
            ? UNKNOWN_MUTATION_OUTCOME
            : {}),
        }, failure.status);
      }
      if (!validResolvedScope(result.scope, input)) {
        return respond({
          ok: false,
          error: "owner_review_response_invalid",
          ...(reviewStarted ? UNKNOWN_MUTATION_OUTCOME : {}),
        }, 503);
      }
      const scope = result.scope;
      const common = {
        ok: true,
        schema_version: SCHEMA_VERSION,
        action: input.action,
        namespace: scope.namespace,
        project_id: scope.projectId,
        project_key: scope.projectKey,
        retrieval_does_not_grant_authority: true,
      };
      if (input.action === "read_review_snapshot") {
        if (!validOwnerSnapshot(result.data, input, scope, principal)) {
          return respond(
            { ok: false, error: "owner_review_response_invalid" },
            503,
          );
        }
        return respond({
          ...common,
          snapshot: result.data,
          mutation_performed: false,
        }, 200);
      }
      if (input.action === "read_review_receipt") {
        if (
          !isRecord(result.data) || Object.keys(result.data).some((key) =>
            !["found", "receipt"].includes(key)
          ) || typeof result.data.found !== "boolean" ||
          (result.data.found
            ? !validOwnerReceipt(result.data.receipt, input, scope)
            : result.data.receipt !== null)
        ) {
          return respond(
            { ok: false, error: "owner_review_response_invalid" },
            503,
          );
        }
        return respond({
          ...common,
          found: result.data.found,
          receipt: result.data.receipt,
          mutation_performed: false,
        }, 200);
      }
      if (!validOwnerReceipt(result.data, input, scope)) {
        return respond({
          ok: false,
          error: "owner_review_response_invalid",
          ...UNKNOWN_MUTATION_OUTCOME,
        }, 503);
      }
      return respond({ ...common, receipt: result.data }, 200);
    } catch (error) {
      const timedOut = error instanceof TransportBoundaryError &&
        ["transport_timeout", "transport_aborted"].includes(error.code);
      return respond({
        ok: false,
        error: timedOut ? "owner_review_timeout" : "owner_review_unavailable",
        ...(reviewStarted ? UNKNOWN_MUTATION_OUTCOME : {}),
      }, timedOut ? 504 : 503);
    } finally {
      deadline.dispose();
    }
  };
}
