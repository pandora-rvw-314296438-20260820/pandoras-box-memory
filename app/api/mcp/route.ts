import { NextRequest } from "next/server";
import {
  cancelTransportBody,
  createTransportDeadline,
  readBoundedText,
  readJsonResponse,
  readRequestJson,
  requestBodyErrorResponse,
  runTransport,
  TransportBoundaryError,
  transportJsonResponse,
  UNKNOWN_MUTATION_OUTCOME,
} from "@/lib/http/bounded-transport";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 500_000;
const TIMEOUT_MS = 15_000;

function supabaseUrl() {
  const value = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!value) throw new Error("supabase_public_config_missing");
  return value.replace(/\/$/, "");
}

function protectedResourceUrl(request: NextRequest) {
  return `${request.nextUrl.origin}/.well-known/oauth-protected-resource/api/mcp`;
}

function unauthorized(request: NextRequest) {
  return transportJsonResponse({ error: "unauthorized", reason: "missing_bearer" }, 401, {
    "www-authenticate": `Bearer realm="pandora-memory", resource_metadata="${protectedResourceUrl(request)}"`,
  });
}

function mayMutate(body: Record<string, unknown>) {
  if (typeof body.method === "string" && ["initialize", "ping", "tools/list", "notifications/initialized"].includes(body.method)) {
    return false;
  }
  if (body.method === "tools/call") {
    const params = body.params as { name?: unknown } | undefined;
    if (params?.name === "memory_health" || params?.name === "memory_search") return false;
  }
  // Unknown tools/methods are conservatively treated as possible writes.
  return true;
}

function unknownOutcome(body: Record<string, unknown>) {
  if (body.error && typeof body.error === "object" && !Array.isArray(body.error)) {
    const error = body.error as Record<string, unknown>;
    const data = error.data && typeof error.data === "object" && !Array.isArray(error.data)
      ? error.data : error.data === undefined ? {} : { upstream_error_data: error.data };
    return { ...body, error: { ...error, data: { ...data, ...UNKNOWN_MUTATION_OUTCOME } } };
  }
  return { ...body, ...UNKNOWN_MUTATION_OUTCOME };
}

function internalRpcError(body: Record<string, unknown>) {
  if (!body.error || typeof body.error !== "object") return false;
  const code = (body.error as { code?: unknown }).code;
  // JSON-RPC may report a lost database result with HTTP 200. Validation and
  // method-not-found errors stay distinct from server/internal uncertainty.
  return typeof code === "number" && (code === -32603 || (code >= -32099 && code <= -32000));
}

async function proxy(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  if (!authorization) return unauthorized(request);

  let upstream: string;
  try {
    upstream = new URL(`${supabaseUrl()}/functions/v1/pandora-machine-gateway`).toString();
  } catch {
    return transportJsonResponse({ error: "mcp_misconfigured" }, 503);
  }
  const deadline = createTransportDeadline(TIMEOUT_MS, request.signal);
  let dispatched = false;
  let mutation = false;
  let id: unknown = null;
  const responseHeaders = new Headers({ "cache-control": "no-store" });

  try {
    let body: Record<string, unknown> | undefined;
    if (request.method !== "GET" && request.method !== "HEAD") {
      try {
        body = await readRequestJson(request, MAX_BODY_BYTES, deadline.signal);
      } catch (error) {
        return requestBodyErrorResponse(error);
      }
      id = typeof body.id === "string" || typeof body.id === "number" ? body.id : null;
      mutation = mayMutate(body);
    }
    let serializedBody: string | undefined;
    try {
      serializedBody = body === undefined ? undefined : JSON.stringify(body);
    } catch {
      return requestBodyErrorResponse(new TransportBoundaryError("invalid_json"));
    }
    const headers = new Headers();
    headers.set("authorization", authorization);
    headers.set("content-type", request.headers.get("content-type") || "application/json");
    for (const name of ["mcp-protocol-version", "mcp-session-id"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    // No method is automatically retried. Abort limits our transport wait;
    // it cannot establish whether a dispatched tool committed a mutation.
    const response = await runTransport(() => {
      dispatched = true;
      return fetch(upstream, {
        method: request.method,
        headers,
        body: serializedBody,
        cache: "no-store",
        redirect: "error",
        signal: deadline.signal,
      });
    }, deadline.signal, cancelTransportBody);

    for (const name of ["www-authenticate", "mcp-session-id"]) {
      const value = response.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }

    // The current machine gateway emits JSON and empty 202 acknowledgements,
    // not SSE. Keep acknowledgements bodyless; validate every JSON response.
    if (response.status === 202 || response.status === 204) {
      const text = await readBoundedText(response, MAX_RESPONSE_BYTES, deadline.signal);
      if (text === "") return new Response(null, { status: response.status, headers: responseHeaders });
      throw new TransportBoundaryError("invalid_json_response");
    }
    const result = await readJsonResponse(response, MAX_RESPONSE_BYTES, deadline.signal);
    const ambiguousStatus = response.status === 408 || response.status >= 500 || internalRpcError(result);
    return transportJsonResponse(
      mutation && ambiguousStatus ? unknownOutcome(result) : result,
      response.status,
      responseHeaders,
    );
  } catch (error) {
    const code = error instanceof TransportBoundaryError ? error.code : "transport_unavailable";
    const timeout = code === "transport_timeout";
    const aborted = code === "transport_aborted";
    const malformed = ["invalid_json_response", "invalid_json", "invalid_utf8", "invalid_content_length"].includes(code);
    const status = timeout ? 504 : aborted ? 408 : code === "body_too_large" || malformed ? 502 : 503;
    const message = timeout ? "mcp_timeout" : aborted ? "mcp_request_aborted"
      : code === "body_too_large" ? "mcp_response_too_large"
      : malformed ? "invalid_mcp_response" : "mcp_unavailable";
    return transportJsonResponse({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message,
        ...(mutation && dispatched ? { data: UNKNOWN_MUTATION_OUTCOME } : {}),
      },
    }, status, responseHeaders);
  } finally {
    deadline.dispose();
  }
}

export async function GET(request: NextRequest) {
  return proxy(request);
}

export async function POST(request: NextRequest) {
  return proxy(request);
}
