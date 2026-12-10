import {
  type IncomingMessage,
} from "node:http";
import {
  randomBytes,
} from "node:crypto";
import {
  Readable,
} from "node:stream";
import {
  fetch as undiciFetch,
} from "undici";
import type {
  ByteRangeRequest,
  ByteRange,
} from "./hls-proxy-types";
export const SESSION_IDLE_MS = 15 * 60_000;
export const SESSION_SWEEP_MS = 60_000;
export const PROGRESSIVE_VOD_PREFETCH_BYTES = 25 * 1024 * 1024;
export const PROGRESSIVE_VOD_MAX_CACHE_BYTES = PROGRESSIVE_VOD_PREFETCH_BYTES * 2;
export const PROGRESSIVE_VOD_MAX_CACHEABLE_REQUEST_BYTES = 2 * 1024 * 1024;
export const MPEGTS_UPSTREAM_IDLE_MS = 3_000;
export const AUTO_WARM_RESPONSE_TTL_MS = 30_000;
export const DEFAULT_AUTO_STARTUP_TIMEOUT_MS = 15_000;
export const DEFAULT_RELEASE_TEARDOWN_TIMEOUT_MS = 5_000;
export const MAX_DASH_LICENSE_REQUEST_BYTES = 32 * 1024 * 1024;
export const MAX_DASH_RESOURCES_PER_SESSION = 4096;
export const DASH_UPSTREAM_URI_HEADER = "x-arm-nator-upstream-uri";
export const DASH_REQUEST_ID_HEADER = "x-arm-nator-request-id";
export const DASH_RESOURCE_KIND_HEADER = "x-arm-nator-resource-kind";

export function fetchProviderUpstream(requestUrl: URL, init: RequestInit): Promise<Response> {
  // Electron 44's Node 24 global fetch crashes if an HTTP/1 socket reaches EOF
  // while its response parser is paused. The pinned Undici client includes the
  // upstream fix; its Fetch types are separate from Electron's DOM globals.
  return undiciFetch(
    requestUrl.toString(),
    init as unknown as Parameters<typeof undiciFetch>[1],
  ) as unknown as Promise<Response>;
}

/**
 * Read an upstream range only while it remains within the proxy's bounded
 * cache budget. Some providers ignore a Range header and return a much larger
 * body, so arrayBuffer() would otherwise allow an unbounded allocation.
 */
export async function readResponseBodyBounded(
  response: Response,
  maxBytes: number,
): Promise<Buffer | null> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }

  if (!response.body) {
    return Buffer.alloc(0);
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        return Buffer.concat(chunks, total);
      }
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Destroy a bridged Fetch body and wait for Node's local readable to close.
 * Readable.fromWeb() can emit its cancellation error asynchronously, so keep a
 * listener installed until the terminal close event instead of acknowledging
 * cleanup immediately after destroy().
 */
export function destroyReadableAndWait(body: Readable): Promise<Error | undefined> {
  if (body.closed) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let failure: Error | undefined;
    const cleanup = () => {
      body.off("error", onError);
      body.off("close", onClose);
    };
    const onError = (error: Error) => { failure ??= error; };
    const onClose = () => {
      cleanup();
      resolve(failure);
    };
    body.on("error", onError);
    body.once("close", onClose);
    if (body.closed) {
      onClose();
    } else if (!body.destroyed) {
      body.destroy();
    }
  });
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function opaqueId(bytes = 24): string {
  return randomBytes(bytes).toString("hex");
}

export async function readIncomingBodyBounded(
  request: IncomingMessage,
  maxBytes: number,
): Promise<Buffer | null> {
  const declaredLength = Number(request.headers["content-length"]);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    request.resume();
    return null;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += value.length;
    if (total > maxBytes) {
      chunks.length = 0;
      request.resume();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

export function parseByteRange(range: string | undefined): ByteRangeRequest | null {
  if (!range) {
    return null;
  }

  const match = /^bytes=(\d+)-(\d*)$/.exec(range.trim());
  if (!match) {
    return null;
  }

  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : null;
  if (
    !Number.isSafeInteger(start) ||
    (end !== null && (!Number.isSafeInteger(end) || end < start))
  ) {
    return null;
  }
  return { start, end };
}

export function parseContentRange(
  value: string | null,
): (ByteRange & { total: number }) | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value?.trim() ?? "");
  if (!match) {
    return null;
  }

  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    end < start ||
    total <= end
  ) {
    return null;
  }
  return { start, end, total };
}
