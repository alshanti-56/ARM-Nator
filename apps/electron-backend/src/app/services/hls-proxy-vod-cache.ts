import {
  type ServerResponse,
} from "node:http";
import {
  recoverProgressiveResponse,
} from "./progressive-response-recovery";
import {
  PROGRESSIVE_VOD_PREFETCH_BYTES,
  PROGRESSIVE_VOD_MAX_CACHE_BYTES,
  DEFAULT_AUTO_STARTUP_TIMEOUT_MS,
  readResponseBodyBounded,
  opaqueId,
  parseContentRange,
} from "./hls-proxy-helpers";
import type {
  ProxyResource,
  ProgressiveVodCache,
  ByteRangeRequest,
  ByteRange,
  ProxySession,
  ProxyRequestDiagnostics,
} from "./hls-proxy-types";
import type {
  HlsProxyUpstream,
} from "./hls-proxy-upstream";

/** Progressive-VOD byte-range cache and stalled-download recovery for proxy sessions. */
export class HlsProxyVodCache {
  constructor(
    private readonly sessions: ReadonlyMap<string, ProxySession>,
    private readonly upstream: HlsProxyUpstream,
  ) {}

  recoverProgressiveUpstream(
    upstream: Response,
    context: ProxyRequestDiagnostics,
    session: ProxySession,
    resource: ProxyResource,
    signal: AbortSignal,
    continuous = false,
  ): Response {
    const phase = `${context.phase}-continuation`;
    return recoverProgressiveResponse(upstream, signal, async (range, validator) => {
      const headers = this.upstream.upstreamHeaders(session, resource.url, range);
      if (validator) headers["if-range"] = validator;
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), DEFAULT_AUTO_STARTUP_TIMEOUT_MS);
      try {
        // Revisit the provider URL so one-use redirect tokens can be reacquired.
        return await this.upstream.fetchUpstream(context, phase, resource.url, {
          method: "GET", headers, redirect: "follow",
          signal: AbortSignal.any([signal, deadline.signal]),
        });
      } finally {
        clearTimeout(timer);
      }
    }, continuous);
  }

  serveProgressiveVodCache(
    session: ProxySession,
    resource: ProxyResource,
    requestedRange: ByteRangeRequest,
    response: ServerResponse,
  ): boolean {
    const cache = resource.progressiveVodCache;
    const responseEnd =
      cache && requestedRange.end !== null
        ? Math.min(requestedRange.end, cache.total - 1)
        : cache?.end;
    if (
      !cache ||
      responseEnd === undefined ||
      requestedRange.start < cache.start ||
      requestedRange.start > cache.end ||
      responseEnd > cache.end
    ) {
      return false;
    }

    const offset = requestedRange.start - cache.start;
    const length = responseEnd - requestedRange.start + 1;
    const body = cache.body.subarray(offset, offset + length);
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Content-Length", body.length);
    response.setHeader(
      "Content-Range",
      `bytes ${requestedRange.start}-${responseEnd}/${cache.total}`,
    );
    if (cache.contentType) {
      response.setHeader("Content-Type", cache.contentType);
    }
    response.writeHead(206);
    response.end(body);
    this.storeProgressiveVodCache(
      session,
      resource,
      cache,
      cache.contentType,
      cache.body,
      false,
    );
    return true;
  }

  async waitForProgressiveVodPrefetch(
    resource: ProxyResource,
    requestedRange: ByteRangeRequest,
  ): Promise<void> {
    const prefetchRange = resource.progressiveVodPrefetchRange;
    if (!prefetchRange || !resource.progressiveVodPrefetch) {
      return;
    }
    const requestedEnd =
      requestedRange.end ??
      (resource.progressiveVodTotal ?? Number.MAX_SAFE_INTEGER) - 1;
    if (
      requestedRange.start < prefetchRange.start ||
      requestedEnd > prefetchRange.end
    ) {
      return;
    }
    await resource.progressiveVodPrefetch.catch(() => undefined);
  }

  storeProgressiveVodCache(
    session: ProxySession,
    resource: ProxyResource,
    range: ByteRange & { total: number },
    contentType: string | null,
    body: Buffer,
    prefetchNext = true,
    preserveExistingWindow = false,
    requestDiagnostics?: ProxyRequestDiagnostics,
  ): void {
    const incomingCache: ProgressiveVodCache = {
      start: range.start,
      end: range.end,
      total: range.total,
      contentType,
      body,
    };
    const existingCache = resource.progressiveVodCache;
    const isAdjacent =
      !existingCache ||
      (existingCache.total === incomingCache.total &&
        incomingCache.start <= existingCache.end + 1 &&
        incomingCache.end >= existingCache.start - 1);
    if (
      preserveExistingWindow &&
      existingCache &&
      !isAdjacent &&
      !(
        incomingCache.start < existingCache.start &&
        incomingCache.start <= PROGRESSIVE_VOD_PREFETCH_BYTES
      )
    ) {
      return;
    }
    const mergedStart = existingCache
      ? Math.min(existingCache.start, incomingCache.start)
      : incomingCache.start;
    const mergedEnd = existingCache
      ? Math.max(existingCache.end, incomingCache.end)
      : incomingCache.end;
    if (
      existingCache &&
      existingCache.total === incomingCache.total &&
      incomingCache.start <= existingCache.end + 1 &&
      incomingCache.end >= existingCache.start - 1 &&
      mergedEnd - mergedStart + 1 <= PROGRESSIVE_VOD_MAX_CACHE_BYTES
    ) {
      const mergedBody = Buffer.alloc(mergedEnd - mergedStart + 1);
      existingCache.body.copy(mergedBody, existingCache.start - mergedStart);
      incomingCache.body.copy(mergedBody, incomingCache.start - mergedStart);
      resource.progressiveVodCache = {
        start: mergedStart,
        end: mergedEnd,
        total: incomingCache.total,
        contentType: incomingCache.contentType ?? existingCache.contentType,
        body: mergedBody,
      };
    } else {
      resource.progressiveVodCache = incomingCache;
    }
    const nextStart = range.end + 1;
    if (
      !prefetchNext ||
      nextStart >= range.total ||
      resource.progressiveVodPrefetch
    ) {
      return;
    }

    const nextEnd = Math.min(
      range.total - 1,
      nextStart + PROGRESSIVE_VOD_PREFETCH_BYTES - 1,
    );
    const controller = new AbortController();
    session.requests.add(controller);
    resource.progressiveVodPrefetchRange = { start: nextStart, end: nextEnd };
    // Prefetch is concurrent with the client response. Its phase/error state
    // must not mutate the diagnostics context belonging to that response.
    const context: ProxyRequestDiagnostics = {
      requestId: opaqueId(16),
      sessionId:
        requestDiagnostics?.sessionId ??
        [...this.sessions.entries()].find(
          ([, candidate]) => candidate === session,
        )?.[0] ??
        "",
      resourceId:
        requestDiagnostics?.resourceId ??
        session.resourceIds.get(resource.url) ??
        "",
      sourceUrl: session.sourceUrl,
      resourceKind: "progressive-vod",
      phase: "prefetch",
      upstreamErrorRecorded: false,
    };
    const prefetch = this.upstream.fetchUpstream(context, "prefetch", resource.url, {
      method: "GET",
      headers: this.upstream.upstreamHeaders(
        session,
        resource.url,
        `bytes=${nextStart}-${nextEnd}`,
      ),
      redirect: "follow",
      signal: controller.signal,
    })
      .then(async (response) => {
        const upstream = this.recoverProgressiveUpstream(response, context, session, resource, controller.signal);
        if (!upstream.ok || upstream.status !== 206 || !upstream.body) {
          await upstream.body?.cancel().catch(() => undefined);
          return;
        }
        const contentRange = parseContentRange(
          upstream.headers.get("content-range"),
        );
        if (!contentRange || contentRange.start !== nextStart) {
          await upstream.body.cancel().catch(() => undefined);
          return;
        }
        const prefetchedBody = await readResponseBodyBounded(
          upstream,
          PROGRESSIVE_VOD_MAX_CACHE_BYTES,
        );
        if (!prefetchedBody) {
          return;
        }
        if (
          prefetchedBody.length !==
          contentRange.end - contentRange.start + 1
        ) {
          return;
        }
        this.storeProgressiveVodCache(
          session,
          resource,
          contentRange,
          upstream.headers.get("content-type"),
          prefetchedBody,
          false,
        );
      })
      .catch(() => undefined)
      .finally(() => {
        session.requests.delete(controller);
        resource.progressiveVodPrefetch = undefined;
        resource.progressiveVodPrefetchRange = undefined;
      });
    resource.progressiveVodPrefetch = prefetch;
  }
}
