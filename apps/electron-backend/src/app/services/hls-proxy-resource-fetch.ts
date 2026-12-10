import type { IncomingMessage } from "node:http";
import type { ByteRangeRequest, ProxyRequestDiagnostics, ProxyResource, ProxySession } from "./hls-proxy-types";
import {
  PROGRESSIVE_VOD_MAX_CACHEABLE_REQUEST_BYTES,
  PROGRESSIVE_VOD_PREFETCH_BYTES,
  parseContentRange,
} from "./hls-proxy-helpers";
import { addLiveManifestRefreshNonce, shouldRefreshLiveManifest } from "./hls-proxy-manifest";
import type { HlsProxyUpstream } from "./hls-proxy-upstream";
import type { HlsProxyVodCache } from "./hls-proxy-vod-cache";

export interface FetchRequestedResourceInput {
  readonly request: IncomingMessage;
  readonly session: ProxySession;
  readonly resource: ProxyResource;
  readonly requestedRange: ByteRangeRequest | null;
  readonly continuous: boolean;
  /** A response fetched while Auto checked the stream, reused once. */
  readonly warmedResponse: Response | undefined;
  readonly requestDiagnostics: ProxyRequestDiagnostics;
  readonly signal: AbortSignal;
  readonly upstreamClient: HlsProxyUpstream;
  readonly vodCache: HlsProxyVodCache;
}

/**
 * Fetches the resource a player asked for. Movie byte ranges are widened or
 * retried when the provider rejects them, and a refused live playlist is
 * fetched again from the channel's original address.
 */
export async function fetchRequestedResource({
  request,
  session,
  resource,
  requestedRange,
  continuous,
  warmedResponse,
  requestDiagnostics,
  signal,
  upstreamClient,
  vodCache,
}: FetchRequestedResourceInput): Promise<{ upstream: Response; usedSuccessfulLiveManifestFallback: boolean }> {
  const upstreamRange =
    session.kind === "progressive-vod" && requestedRange?.end === null
      ? `bytes=${requestedRange.start}-${Math.min(
          (resource.progressiveVodTotal ?? Number.MAX_SAFE_INTEGER) - 1,
          requestedRange.start + PROGRESSIVE_VOD_PREFETCH_BYTES - 1,
        )}`
      : request.headers.range;
  let upstream = warmedResponse ?? await upstreamClient.fetchUpstream(
      requestDiagnostics,
      "initial",
      resource.url,
      {
        method: request.method,
        headers: upstreamClient.upstreamHeaders(session, resource.url, upstreamRange),
        redirect: "follow",
        signal: signal,
      },
    );
  if (
    session.kind === "progressive-vod" &&
    requestedRange &&
    request.method === "GET" &&
    (requestedRange.end === null ||
      requestedRange.end - requestedRange.start + 1 <=
        PROGRESSIVE_VOD_MAX_CACHEABLE_REQUEST_BYTES)
  ) {
    const contentRange = parseContentRange(
      upstream.headers.get("content-range"),
    );
    const coversRequestedRange =
      upstream.status === 206 &&
      contentRange !== null &&
      contentRange.start <= requestedRange.start &&
      contentRange.end >= (requestedRange.end ?? requestedRange.start);
    const narrowRangeRejected =
      upstream.status >= 400 && upstream.status < 500;
    if (!coversRequestedRange && narrowRangeRejected) {
      await upstream.body?.cancel().catch(() => undefined);
      const expandedEnd = Math.min(
        (resource.progressiveVodTotal ?? Number.MAX_SAFE_INTEGER) - 1,
        requestedRange.start + PROGRESSIVE_VOD_PREFETCH_BYTES - 1,
      );
      upstream = await upstreamClient.fetchUpstream(
        requestDiagnostics,
        "range-retry",
        resource.url,
        {
          method: "GET",
          headers: upstreamClient.upstreamHeaders(
            session,
            resource.url,
            `bytes=${requestedRange.start}-${expandedEnd}`,
          ),
          redirect: "follow",
          signal: signal,
        },
      );
    }
  }
  if (
    session.kind === "progressive-vod" &&
    requestedRange &&
    request.method === "GET" &&
    (upstream.status === 408 ||
      upstream.status === 429 ||
      upstream.status >= 500)
  ) {
    await upstream.body?.cancel().catch(() => undefined);
    upstream = await upstreamClient.fetchUpstream(
      requestDiagnostics,
      "range-retry",
      resource.url,
      {
        method: "GET",
        headers: upstreamClient.upstreamHeaders(session, resource.url, upstreamRange),
        redirect: "follow",
        signal: signal,
      },
    );
  }
  if (session.kind === "progressive-vod" && request.method === "GET") {
    upstream = vodCache.recoverProgressiveUpstream(upstream, requestDiagnostics, session, resource, signal, continuous);
  }
  let usedSuccessfulLiveManifestFallback = false;
  if (
    session.kind === "hls" &&
    resource.manifestMode !== "vod" &&
    shouldRefreshLiveManifest(upstream.status) &&
    resource.fallbackUrl
  ) {
    await upstream.body?.cancel().catch(() => undefined);
    const refreshUrls = [
      addLiveManifestRefreshNonce(resource.fallbackUrl),
      resource.fallbackUrl,
    ];
    for (const refreshUrl of refreshUrls) {
      upstream = await upstreamClient.fetchUpstream(
        requestDiagnostics,
        refreshUrl === refreshUrls[0]
          ? "manifest-refresh"
          : "manifest-fallback",
        refreshUrl,
        {
          method: request.method,
          headers: upstreamClient.upstreamHeaders(
            session,
            refreshUrl,
            request.headers.range,
          ),
          redirect: "follow",
          signal: signal,
        },
      );
      if (
        !shouldRefreshLiveManifest(upstream.status) ||
        refreshUrl === refreshUrls.at(-1)
      ) {
        break;
      }
      await upstream.body?.cancel().catch(() => undefined);
    }
    usedSuccessfulLiveManifestFallback = upstream.ok;
  }
  return { upstream, usedSuccessfulLiveManifestFallback };
}
