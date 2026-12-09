import { NextRequest, NextResponse } from "next/server";
import {
  readRequestJson,
  requestBodyErrorResponse,
  workloadToken,
} from "@/lib/http/bounded-transport";
import { proxyPandoraMemoryRequest } from "@/lib/services/pandora-memory-bridge-client";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;
const COMMON_KEYS = ["reference_kind", "namespace", "project_id", "project_key"];

// Keep exact reads separate from the fixed search action. A caller cannot
// use this route to dispatch an evidence write or a lifecycle transition.
export async function POST(request: NextRequest) {
  if (!workloadToken(request)) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  let body: Record<string, unknown>;
  try {
    body = await readRequestJson(request, MAX_BODY_BYTES);
  } catch (error) {
    return requestBodyErrorResponse(error);
  }

  const kind = body.reference_kind;
  if (kind !== "candidate" && kind !== "record") {
    return NextResponse.json({ ok: false, error: "invalid_reference_kind" }, { status: 400 });
  }
  const allowed = new Set([
    ...COMMON_KEYS,
    ...(kind === "candidate"
      ? ["candidate_id", "expected_fingerprint"]
      : ["record_id", "expected_content_hash"]),
  ]);
  if (Object.keys(body).some(key => !allowed.has(key))) {
    return NextResponse.json({ ok: false, error: "unexpected_field" }, { status: 400 });
  }
  const { reference_kind: _kind, ...payload } = body;
  return proxyPandoraMemoryRequest(
    request,
    { ...payload, action: kind === "candidate" ? "read_candidate" : "read_record" },
    { target: "search" },
  );
}
