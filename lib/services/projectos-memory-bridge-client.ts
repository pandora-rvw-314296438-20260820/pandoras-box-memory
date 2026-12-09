import type { NextRequest } from "next/server";
import {
  cancelTransportBody,
  createTransportDeadline,
  readJsonResponse,
  runTransport,
  TransportBoundaryError,
  transportDelay,
  transportJsonResponse,
  UNKNOWN_MUTATION_OUTCOME,
  workloadToken,
} from "@/lib/http/bounded-transport";

const MAX_RESPONSE_BYTES = 500_000;
const TIMEOUT_MS = 8_000;
const SAFE_READ_MAX_ATTEMPTS = 3;
const SAFE_READ_BACKOFF_MS = [125, 350] as const;
const MAX_RETRY_AFTER_MS = 2_000;

// Security boundary: configuration may change the deployment URL only within
// the canonical Memory Supabase project. A stale/foreign public Supabase URL
// can never redirect ProjectOS service-principal authentication.
const CANONICAL_MEMORY_PROJECT_REF = "ivmvufhcsezyhczzondn";
const CANONICAL_BRIDGE_PATH = "/functions/v1/pandora-projectos-bridge";
const DEFAULT_BRIDGE_URL =
  `https://${CANONICAL_MEMORY_PROJECT_REF}.supabase.co${CANONICAL_BRIDGE_PATH}`;

function bridgeUrl() {
  const configured =
    process.env.PANDORA_MEMORY_PROJECTOS_BRIDGE_URL?.trim() ||
    DEFAULT_BRIDGE_URL;
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error("invalid_memory_bridge_url");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== `${CANONICAL_MEMORY_PROJECT_REF}.supabase.co` ||
    url.port ||
    url.pathname !== CANONICAL_BRIDGE_PATH ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("invalid_memory_bridge_url");
  }
  return url.toString();
}

function retrySafeAction(payload: Record<string, unknown>) {
  return payload.action === "health" || payload.action === "search";
}

function retryableBridgeStatus(status: number) {
  return status === 408 || status === 429 || status === 500 ||
    status === 502 || status === 503 || status === 504;
}

function retryAfterMs(response: Response) {
  const raw = response.headers.get("retry-after")?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    return Math.min(Number(raw) * 1000, MAX_RETRY_AFTER_MS);
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(Math.max(parsed - Date.now(), 0), MAX_RETRY_AFTER_MS);
}

function retryDelayMs(attempt: number, response?: Response) {
  const retryAfter = response ? retryAfterMs(response) : null;
  if (retryAfter !== null) return retryAfter;
  return SAFE_READ_BACKOFF_MS[
    Math.min(attempt - 1, SAFE_READ_BACKOFF_MS.length - 1)
  ] ?? 0;
}

export async function proxyProjectOSMemoryRequest(
  request: NextRequest,
  payload: Record<string, unknown>,
) {
  const token = workloadToken(request);
  if (!token) {
    return transportJsonResponse({ ok: false, error: "unauthorized" }, 401);
  }

  // Only read-only health/search calls are retried. A lost write response is
  // ambiguous even when the local fetch was aborted; never replay it here.
  const safeToRetry = retrySafeAction(payload);
  const maxAttempts = safeToRetry ? SAFE_READ_MAX_ATTEMPTS : 1;
  let upstream: string;
  try {
    upstream = bridgeUrl();
  } catch {
    return transportJsonResponse({ ok: false, error: "bridge_misconfigured" }, 500);
  }
  let body: string;
  try {
    body = JSON.stringify(payload);
  } catch {
    return transportJsonResponse({ ok: false, error: "invalid_json" }, 400);
  }
  const deadlineAt = Date.now() + TIMEOUT_MS;
  const deadline = createTransportDeadline(TIMEOUT_MS, request.signal);
  let dispatched = false;
  const uncertainOutcome = () => !safeToRetry && dispatched ? UNKNOWN_MUTATION_OUTCOME : {};
  let terminalError: "bridge_timeout" | "bridge_unavailable" = "bridge_unavailable";

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await runTransport(() => {
          dispatched = true;
          return fetch(upstream, {
            method: "POST",
            cache: "no-store",
            redirect: "error",
            headers: {
              // Supabase reserves Authorization for its gateway. Preserve the
              // workload token in the existing internal authentication header.
              "x-pandora-vercel-oidc": token,
              accept: "application/json",
              "content-type": "application/json",
              "user-agent": "Pandora-Memory-ProjectOS-Proxy/1.3",
            },
            body,
            signal: deadline.signal,
          });
        }, deadline.signal, cancelTransportBody);

        if (safeToRetry && retryableBridgeStatus(response.status) && attempt < maxAttempts) {
          const delayMs = retryDelayMs(attempt, response);
          if (delayMs < deadlineAt - Date.now()) {
            cancelTransportBody(response);
            await transportDelay(delayMs, deadline.signal);
            continue;
          }
        }

        const result = await readJsonResponse(response, MAX_RESPONSE_BYTES, deadline.signal);
        const ambiguousStatus = response.status === 408 || response.status >= 500;
        return transportJsonResponse(
          { ...result, ...(!safeToRetry && ambiguousStatus ? uncertainOutcome() : {}) },
          response.status,
        );
      } catch (error) {
        if (error instanceof TransportBoundaryError) {
          if (error.code === "body_too_large") {
            return transportJsonResponse(
              { ok: false, error: "bridge_response_too_large", ...uncertainOutcome() },
              502,
            );
          }
          if (["invalid_json_response", "invalid_json", "invalid_utf8", "invalid_content_length"].includes(error.code)) {
            return transportJsonResponse(
              { ok: false, error: "invalid_bridge_response", ...uncertainOutcome() },
              502,
            );
          }
          if (error.code === "transport_aborted") {
            return transportJsonResponse(
              { ok: false, error: "bridge_request_aborted", ...uncertainOutcome() },
              408,
            );
          }
        }
        const timedOut = error instanceof TransportBoundaryError && error.code === "transport_timeout";
        terminalError = timedOut ? "bridge_timeout" : "bridge_unavailable";
        if (deadline.signal.aborted || !safeToRetry || attempt >= maxAttempts) break;
        const delayMs = retryDelayMs(attempt);
        if (delayMs >= deadlineAt - Date.now()) break;
        try {
          await transportDelay(delayMs, deadline.signal);
        } catch (delayError) {
          if (delayError instanceof TransportBoundaryError && delayError.code === "transport_aborted") {
            return transportJsonResponse({ ok: false, error: "bridge_request_aborted" }, 408);
          }
          terminalError = "bridge_timeout";
          break;
        }
      }
    }
    return transportJsonResponse(
      { ok: false, error: terminalError, ...uncertainOutcome() },
      terminalError === "bridge_timeout" ? 504 : 503,
    );
  } finally {
    deadline.dispose();
  }
}
