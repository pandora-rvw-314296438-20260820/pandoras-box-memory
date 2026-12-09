import type { NextRequest } from "next/server";
import {
  cancelTransportBody, createTransportDeadline, readJsonResponse, runTransport,
  TransportBoundaryError, transportDelay, transportJsonResponse,
  UNKNOWN_MUTATION_OUTCOME, workloadToken,
} from "@/lib/http/bounded-transport";

const TARGET = "https://xyefkykwuppbweabvvmk.supabase.co/functions/v1/pandora-memory-owner-review";
const SCHEMA = "memory.owner-review-transport.v1";
const TIMEOUT_MS = 25_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const ACTIONS = new Set(["read_review_snapshot", "review_candidate", "read_review_receipt"]);
const READS = new Set(["read_review_snapshot", "read_review_receipt"]);

export function ownerBearer(request: { headers: Headers }) {
  const token = request.headers.get("x-pandora-owner-authorization")?.trim();
  return token && token.length <= 8192 && /^Bearer [A-Za-z0-9._~+/-]+=*$/i.test(token) ? token : null;
}

export async function proxyPandoraOwnerRequest(request: NextRequest, payload: Record<string, unknown>) {
  const workload = workloadToken(request);
  const human = ownerBearer(request);
  if (!workload || workload.length > 8192) return transportJsonResponse({ ok: false, error: "unauthorized" }, 401);
  if (!human) return transportJsonResponse({ ok: false, error: "owner_identity_required" }, 401);
  if (typeof payload.action !== "string" || !ACTIONS.has(payload.action)) return transportJsonResponse({ ok: false, error: "owner_request_invalid" }, 400);
  const isRead = READS.has(payload.action);
  const attempts = isRead ? 3 : 1;
  const deadlineAt = Date.now() + TIMEOUT_MS;
  const deadline = createTransportDeadline(TIMEOUT_MS, request.signal);
  let dispatched = false;
  const uncertainty = () => !isRead && dispatched ? UNKNOWN_MUTATION_OUTCOME : {};
  let body: string;
  try { body = JSON.stringify(payload); }
  catch { deadline.dispose(); return transportJsonResponse({ ok: false, error: "invalid_json" }, 400); }
  try {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const response = await runTransport(() => {
          dispatched = true;
          return fetch(TARGET, {
            method: "POST", cache: "no-store", redirect: "error", signal: deadline.signal,
            headers: { "x-pandora-vercel-oidc": workload, "x-pandora-owner-authorization": human, "content-type": "application/json", accept: "application/json" },
            body,
          });
        }, deadline.signal, cancelTransportBody);
        if (isRead && [408, 429, 500, 502, 503, 504].includes(response.status) && attempt < attempts) {
          const delay = attempt === 1 ? 125 : 350;
          if (delay < deadlineAt - Date.now()) {
            cancelTransportBody(response);
            await transportDelay(delay, deadline.signal);
            continue;
          }
        }
        const result = await readJsonResponse(response, MAX_RESPONSE_BYTES, deadline.signal);
        if (!response.ok) {
          const error = typeof result.error === "string" && /^[a-z0-9_]{1,80}$/.test(result.error) ? result.error : "owner_review_failed";
          const ambiguous = response.status === 408 || response.status >= 500 || result.outcome_unknown === true;
          return transportJsonResponse({ ok: false, error, ...(ambiguous ? uncertainty() : {}) }, response.status);
        }
        if (result.ok !== true || result.schema_version !== SCHEMA || result.action !== payload.action ||
          result.namespace !== payload.namespace ||
          (payload.project_id !== undefined && result.project_id !== String(payload.project_id).toLowerCase()) ||
          (payload.project_key !== undefined && result.project_key !== payload.project_key)) {
          return transportJsonResponse({ ok: false, error: "owner_review_response_invalid", ...uncertainty() }, 502);
        }
        return transportJsonResponse(result, response.status);
      } catch (error) {
        if (error instanceof TransportBoundaryError) {
          if (["body_too_large", "invalid_json_response", "invalid_json", "invalid_utf8", "invalid_content_length"].includes(error.code)) {
            return transportJsonResponse({ ok: false, error: "owner_review_response_invalid", ...uncertainty() }, 502);
          }
          if (error.code === "transport_aborted") return transportJsonResponse({ ok: false, error: "owner_review_request_aborted", ...uncertainty() }, 408);
          if (error.code === "transport_timeout") return transportJsonResponse({ ok: false, error: "owner_review_timeout", ...uncertainty() }, 504);
        }
        if (!isRead || attempt >= attempts || deadline.signal.aborted) return transportJsonResponse({ ok: false, error: "owner_review_unavailable", ...uncertainty() }, 503);
        await transportDelay(attempt === 1 ? 125 : 350, deadline.signal);
      }
    }
    return transportJsonResponse({ ok: false, error: "owner_review_unavailable", ...uncertainty() }, 503);
  } catch (error) {
    const aborted = error instanceof TransportBoundaryError && error.code === "transport_aborted";
    return transportJsonResponse({ ok: false, error: aborted ? "owner_review_request_aborted" : "owner_review_timeout", ...uncertainty() }, aborted ? 408 : 504);
  } finally { deadline.dispose(); }
}
