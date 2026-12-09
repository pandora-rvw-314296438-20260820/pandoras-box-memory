/** Shared bounds for the web transport; upstream authorization remains authoritative. */
export class TransportBoundaryError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "TransportBoundaryError";
    this.code = code;
  }
}

export function workloadToken(request: { headers: Headers }) {
  const dedicated = request.headers.get("x-pandora-vercel-oidc")?.trim();
  if (dedicated) return dedicated;
  const [scheme, token] = (request.headers.get("authorization") ?? "").split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}

function abortError(signal: AbortSignal) {
  return signal.reason instanceof TransportBoundaryError
    ? signal.reason
    : new TransportBoundaryError("transport_aborted");
}

export function assertTransportActive(signal: AbortSignal) {
  if (signal.aborted) throw abortError(signal);
}

export function createTransportDeadline(timeoutMs: number, parent?: AbortSignal) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(new TransportBoundaryError("transport_aborted"));
  const timer = setTimeout(() => {
    controller.abort(new TransportBoundaryError("transport_timeout"));
  }, timeoutMs);
  if (parent?.aborted) onAbort();
  else parent?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onAbort);
    },
  };
}

/** A deadline also bounds adapters that do not promptly reject on abort. */
export function runTransport<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
  onLateValue?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      reject(abortError(signal));
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve().then(() => {
      assertTransportActive(signal);
      return operation();
    }).then((value) => {
      if (settled) {
        onLateValue?.(value);
        return;
      }
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    }, (error: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
  });
}

export function cancelTransportBody(message: { body: ReadableStream<Uint8Array> | null }) {
  // Cancellation is best effort and must not itself hold the response open.
  void message.body?.cancel().catch(() => undefined);
}

export function transportDelay(ms: number, signal: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return runTransport(() => new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  }), signal).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export async function readBoundedText(
  message: { headers: Headers; body: ReadableStream<Uint8Array> | null },
  maxBytes: number,
  signal: AbortSignal,
) {
  try {
    assertTransportActive(signal);
    const declared = message.headers.get("content-length");
    if (declared !== null) {
      if (!/^\d+$/.test(declared.trim())) {
        throw new TransportBoundaryError("invalid_content_length");
      }
      if (Number(declared) > maxBytes) {
        throw new TransportBoundaryError("body_too_large");
      }
    }
  } catch (error) {
    cancelTransportBody(message);
    throw error;
  }

  if (!message.body) return "";
  const reader = message.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await runTransport(() => reader.read(), signal);
      if (done) break;
      if (!value) continue;
      size += value.byteLength;
      if (size > maxBytes) throw new TransportBoundaryError("body_too_large");
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new TransportBoundaryError("invalid_utf8");
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export function parseJsonObject(text: string): Record<string, unknown> {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new TransportBoundaryError("invalid_json");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new TransportBoundaryError("invalid_json");
  }
  return body as Record<string, unknown>;
}

export async function readRequestJson(
  request: Request,
  maxBytes: number,
  parentSignal: AbortSignal = request.signal,
) {
  const deadline = createTransportDeadline(5_000, parentSignal);
  try {
    return parseJsonObject(await readBoundedText(request, maxBytes, deadline.signal));
  } finally {
    deadline.dispose();
  }
}

export async function readJsonResponse(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
) {
  const mediaType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!mediaType || !/^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(mediaType)) {
    cancelTransportBody(response);
    throw new TransportBoundaryError("invalid_json_response");
  }
  return parseJsonObject(await readBoundedText(response, maxBytes, signal));
}

export function transportJsonResponse(body: unknown, status: number, headers?: HeadersInit) {
  const text = JSON.stringify(body);
  // Parsing and reserializing numbers/escapes can change the byte count, and
  // mutation uncertainty adds metadata. Bound the actual outgoing JSON too.
  if (new TextEncoder().encode(text).byteLength > 500_000) {
    throw new TransportBoundaryError("body_too_large");
  }
  const responseHeaders = new Headers(headers);
  responseHeaders.set("content-type", "application/json; charset=utf-8");
  responseHeaders.set("cache-control", "no-store");
  responseHeaders.set("x-content-type-options", "nosniff");
  return new Response(text, { status, headers: responseHeaders });
}

export function requestBodyErrorResponse(error: unknown) {
  const code = error instanceof TransportBoundaryError ? error.code : "invalid_body";
  const status = code === "body_too_large" ? 413
    : code === "transport_timeout" || code === "transport_aborted" ? 408 : 400;
  const publicCode = code === "transport_timeout" ? "request_timeout"
    : code === "transport_aborted" ? "request_aborted"
    : code === "invalid_utf8" ? "invalid_json" : code;
  return transportJsonResponse({ ok: false, error: publicCode }, status);
}

/** Transport cancellation cannot prove a dispatched mutation was rolled back. */
export const UNKNOWN_MUTATION_OUTCOME = {
  outcome_unknown: true,
  retryable: false,
  reconciliation_required: true,
} as const;
