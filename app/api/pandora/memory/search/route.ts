import { NextRequest, NextResponse } from "next/server";
import {
  readRequestJson,
  requestBodyErrorResponse,
  workloadToken,
} from "@/lib/http/bounded-transport";
import { proxyPandoraMemoryRequest } from "@/lib/services/pandora-memory-bridge-client";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 64 * 1024;

const ALLOWED_KEYS = new Set([
  "namespace",
  "project_id",
  "project_key",
  "query",
  "current_task",
  "max_items",
  "include_semantic",
  "include_profiles",
  "include_recent",
  "include_open_loops",
  "include_proposed",
  "canon_statuses",
  "intent",
  "intent_domain",
  "intentDomain",
  "action_mode",
  "actionMode",
  "consequential",
  "required_capabilities",
  "requiredCapabilities",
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

  const payload = Object.fromEntries(
    Object.entries(body).filter(([key]) => ALLOWED_KEYS.has(key)),
  );

  return proxyPandoraMemoryRequest(
    request,
    {
      action: "search",
      ...payload,
    },
    { target: "search" },
  );
}
