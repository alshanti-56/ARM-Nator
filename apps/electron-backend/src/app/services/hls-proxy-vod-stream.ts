import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import {
  PROGRESSIVE_VOD_MAX_CACHE_BYTES,
  PROGRESSIVE_VOD_PREFETCH_BYTES,
  destroyReadableAndWait,
  parseContentRange,
  readResponseBodyBounded,
} from "./hls-proxy-helpers";
import { copyResponseHeaders } from "./hls-proxy-headers";
import type { ByteRange, ByteRangeRequest, ProxyRequestDiagnostics, ProxyResource, ProxySession } from "./hls-proxy-types";
import type { HlsProxyVodCache } from "./hls-proxy-vod-cache";

export interface StreamProgressiveOpenRangeInput {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  /** The request's abort handler; detached so the cache read can finish. */
  readonly abort: () => void;
  readonly upstream: Response;
  readonly session: ProxySession;
  readonly resource: ProxyResource;
  readonly openRange: ByteRange & { total: number };
  readonly requestDiagnostics: ProxyRequestDiagnostics;
  readonly vodCache: HlsProxyVodCache;
}

/**
 * Streams an open-ended progressive-VOD range to the player while caching its
 * start, so the player's follow-up range can be answered locally.
 */
export async function streamProgressiveOpenRange({
  request,
  response,
  abort,
  upstream,
  session,
  resource,
  openRange,
  requestDiagnostics,
  vodCache,
}: StreamProgressiveOpenRangeInput): Promise<void> {
  resource.progressiveVodTotal = openRange.total;
  // Chromium sends open-ended ranges for progressive MP4 playback.
  // Some providers close those responses before the advertised
  // Content-Length is delivered. Do not forward that promise on
  // the streaming path; chunked transfer lets the media element
  // observe the actual bytes and request the next range.
  copyResponseHeaders(upstream, response);
  response.setHeader(
    "Content-Range",
    `bytes ${openRange.start}-${openRange.end}/${openRange.total}`,
  );
  const [clientStream, cacheStream] = (
    upstream.body as ReadableStream<Uint8Array>
  ).tee();
  // Chromium may cancel the first open-ended response after it
  // has learned the MP4 tail offset. Keep the finite upstream
  // read alive so the overlapping follow-up range can use the
  // local cache instead of hitting the provider again.
  request.off("aborted", abort);
  response.off("close", abort);
  const cachePromise = (async () => {
    const reader = cacheStream.getReader();
    const chunks: Buffer[] = [];
    let cachedBytes = 0;
    try {
      while (cachedBytes < PROGRESSIVE_VOD_PREFETCH_BYTES) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        const remaining = PROGRESSIVE_VOD_PREFETCH_BYTES - cachedBytes;
        const copy = Buffer.from(value.subarray(0, remaining));
        chunks.push(copy);
        cachedBytes += copy.length;
      }
      const expectedBytes =
        openRange.end - openRange.start + 1;
      if (cachedBytes === expectedBytes) {
        vodCache.storeProgressiveVodCache(
          session,
          resource,
          openRange,
          upstream.headers.get("content-type"),
          Buffer.concat(chunks),
          true,
          true,
          requestDiagnostics,
        );
      }
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  })();
  response.writeHead(upstream.status);
  const clientPromise = new Promise<void>((resolve, reject) => {
    const body = Readable.fromWeb(clientStream as never);
    let settled = false;
    let terminating = false;
    const cleanup = () => {
      body.off("error", fail);
      response.off("error", fail);
      response.off("close", close);
      response.off("finish", finish);
    };
    const complete = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    const close = () => {
      if (settled || terminating) return;
      terminating = true;
      body.unpipe(response);
      void destroyReadableAndWait(body).then((destroyError) => {
        if (settled) return;
        if (destroyError) {
          settled = true;
          cleanup();
          reject(destroyError);
        } else {
          complete();
        }
      });
    };
    const fail = (error: Error) => {
      if (settled || terminating) return;
      terminating = true;
      body.unpipe(response);
      void destroyReadableAndWait(body).then((destroyError) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error ?? destroyError);
      });
    };
    const finish = () => {
      if (!terminating) complete();
    };
    body.once("error", fail);
    response.once("error", fail);
    response.once("close", close);
    response.once("finish", finish);
    if (response.destroyed) {
      close();
      return;
    }
    if (response.writableFinished) {
      complete();
      return;
    }
    body.pipe(response);
  });
  const [clientResult] = await Promise.allSettled([
    clientPromise,
    cachePromise,
  ]);
  if (clientResult.status === "rejected") {
    throw clientResult.reason;
  }
}

export interface ServeProgressiveRangeInput {
  readonly response: ServerResponse;
  readonly upstream: Response;
  readonly session: ProxySession;
  readonly resource: ProxyResource;
  readonly requestedRange: ByteRangeRequest;
  readonly requestDiagnostics: ProxyRequestDiagnostics;
  readonly vodCache: HlsProxyVodCache;
}

/**
 * Answers a small, bounded movie byte range from one provider response and
 * caches it. A provider answer that does not cover the range becomes a 502.
 */
export async function serveProgressiveRange({
  response,
  upstream,
  session,
  resource,
  requestedRange,
  requestDiagnostics,
  vodCache,
}: ServeProgressiveRangeInput): Promise<void> {
  const body = await readResponseBodyBounded(
    upstream,
    PROGRESSIVE_VOD_MAX_CACHE_BYTES,
  );
  if (!body) {
    response.removeHeader("content-length");
    response.removeHeader("content-range");
    response.writeHead(502).end();
    return;
  }
  const contentRange = parseContentRange(
    upstream.headers.get("content-range"),
  );
  if (contentRange) {
    resource.progressiveVodTotal = contentRange.total;
  }
  if (
    contentRange &&
    contentRange.start <= requestedRange.start &&
    body.length === contentRange.end - contentRange.start + 1
  ) {
    const clientEnd = Math.min(
      requestedRange.end ?? contentRange.end,
      contentRange.total - 1,
    );
    if (clientEnd > contentRange.end) {
      response.removeHeader("content-length");
      response.removeHeader("content-range");
      response.writeHead(502).end();
      return;
    }
    const offset = requestedRange.start - contentRange.start;
    const clientBody = body.subarray(
      offset,
      offset + clientEnd - requestedRange.start + 1,
    );
    response.setHeader("Content-Length", clientBody.length);
    response.setHeader(
      "Content-Range",
      `bytes ${requestedRange.start}-${clientEnd}/${contentRange.total}`,
    );
    response.writeHead(upstream.status);
    response.end(clientBody);
    vodCache.storeProgressiveVodCache(
      session,
      resource,
      contentRange,
      upstream.headers.get("content-type"),
      body,
      true,
      false,
      requestDiagnostics,
    );
    return;
  }
  if (contentRange) {
    response.removeHeader("content-length");
    response.removeHeader("content-range");
    response.writeHead(502).end();
    return;
  }
  response.writeHead(upstream.status);
  response.end(body);
}
