import { NextRequest, NextResponse } from "next/server";
import {
  readRequestJson,
  requestBodyErrorResponse,
  workloadToken,
} from "@/lib/http/bounded-transport";

import { proxyPandoraMemoryRequest } from "@/lib/services/pandora-memory-bridge-client";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;
const ALLOWED_KEYS = new Set([
  "namespace",
  "project_id",
  "project_key",
  "title",
  "summary",
  "proof_stage",
  "evidence_kind",
  "claim",
  "evidence_refs",
  "provenance",
  "idempotency_key",
  "correction_of",
  "correction_expected_content_hash",
  "correction_expected_version",
]);

export async function POST(request: NextRequest) {
  // Check credential presence before consuming a potentially unbounded body.
  // The upstream boundary still verifies identity, scope and project grants.
  if (!workloadToken(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = await readRequestJson(request, MAX_BODY_BYTES);
  } catch (error) {
    return requestBodyErrorResponse(error);
  }

  const entries = Object.entries(body);
  if (entries.some(([key]) => !ALLOWED_KEYS.has(key))) {
    return NextResponse.json({ ok: false, error: "unexpected_field" }, { status: 400 });
  }

  return proxyPandoraMemoryRequest(request, {
    action: "submit_evidence_candidate",
    ...Object.fromEntries(entries),
  });
}
