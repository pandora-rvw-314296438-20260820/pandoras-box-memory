import { NextRequest } from "next/server";
import { readRequestJson, requestBodyErrorResponse, transportJsonResponse, workloadToken } from "@/lib/http/bounded-transport";
import { ownerBearer, proxyPandoraOwnerRequest } from "@/lib/services/pandora-memory-owner-client";

export const dynamic = "force-dynamic";
const COMMON = ["action", "namespace", "project_id", "project_key"];
const KEYS: Record<string, string[]> = {
  read_review_snapshot: [...COMMON, "candidate_id", "review_item_id"],
  read_review_receipt: [...COMMON, "idempotency_key"],
  review_candidate: [...COMMON, "candidate_id", "review_item_id", "decision", "expected_fingerprint", "expected_snapshot_sha256", "expected_review_version", "idempotency_key", "reason", "record_type", "confidence"],
};

export async function POST(request: NextRequest) {
  if (!workloadToken(request)) return transportJsonResponse({ ok: false, error: "unauthorized" }, 401);
  if (!ownerBearer(request)) return transportJsonResponse({ ok: false, error: "owner_identity_required" }, 401);
  if (request.headers.has("origin") || new URL(request.url).search) return transportJsonResponse({ ok: false, error: "invalid_request" }, 400);
  let body: Record<string, unknown>;
  try { body = await readRequestJson(request, 16 * 1024); }
  catch (error) { return requestBodyErrorResponse(error); }
  if (typeof body.action !== "string" || !Object.hasOwn(KEYS, body.action) || Object.keys(body).some((key) => !KEYS[String(body.action)].includes(key))) {
    return transportJsonResponse({ ok: false, error: "owner_request_invalid" }, 400);
  }
  return proxyPandoraOwnerRequest(request, body);
}
