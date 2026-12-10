import {
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  type PlaybackDiagnosticsStore,
} from "./playback-diagnostics.service";
import {
  PROGRESSIVE_VOD_MAX_CACHEABLE_REQUEST_BYTES,
  isHttpUrl,
  opaqueId,
  parseByteRange,
  parseContentRange,
} from "./hls-proxy-helpers";
import {
  copyResponseHeaders,
} from "./hls-proxy-headers";
import {
  isHlsManifest,
  serveHlsManifest,
} from "./hls-proxy-manifest";
import type {
  ProxySession,
  ProxyRequestDiagnostics,
} from "./hls-proxy-types";
import {
  HlsProxyUpstream,
} from "./hls-proxy-upstream";
import {
  fetchRequestedResource,
} from "./hls-proxy-resource-fetch";
import {
  routeProxyRequest,
} from "./hls-proxy-routing";
import {
  addResource,
} from "./hls-proxy-routing";
import {
  discardWarmedResponse,
  takeWarmedResponse,
} from "./hls-proxy-warmed-response";
import {
  serveProgressiveRange,
  streamProgressiveOpenRange,
} from "./hls-proxy-vod-stream";
import {
  HlsProxyVodCache,
} from "./hls-proxy-vod-cache";
import {
  HlsProxyStreamHandlers,
} from "./hls-proxy-stream-handlers";
import {
  pipeUpstreamBody,
} from "./hls-proxy-pipe";

export interface RequestHandlerHost {
  readonly sessions: ReadonlyMap<string, ProxySession>;
  readonly upstream: HlsProxyUpstream;
  readonly vodCache: HlsProxyVodCache;
  readonly streams: HlsProxyStreamHandlers;
  getDiagnostics(): PlaybackDiagnosticsStore | undefined;
  getPort(): number | null;
}

/** Answers one player request to the local proxy server. */
export class HlsProxyRequestHandler {
  constructor(private readonly host: RequestHandlerHost) {}

  async handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const route = routeProxyRequest(request, response, this.host.sessions);
    if (!route) return;
    const { session, resource, sessionId, resourceId, continuousRoute } = route;
    const warmedResponse = takeWarmedResponse(session, resourceId, request);
    const requestDiagnostics: ProxyRequestDiagnostics = warmedResponse?.requestDiagnostics ?? {
      requestId: opaqueId(16),
      sessionId,
      resourceId,
      sourceUrl: session.sourceUrl,
      resourceKind:
        session.kind === "hls"
          ? resource.isManifest || isHlsManifest(null, resource.url)
            ? "hls-manifest"
            : "hls-resource"
          : session.kind === "dash"
            ? resource.resourceKind ?? "unknown"
            : session.kind,
      phase: "initial",
      upstreamErrorRecorded: false,
    };
    let finishHandler!: () => void;
    const handlerFinished = new Promise<void>((resolve) => { finishHandler = resolve; });
    session.activeHandlers.add(handlerFinished);
    session.lastUsedAt = Date.now();
    const controller = new AbortController();
    session.requests.add(controller);
    const warmedController = warmedResponse?.controller;
    const abort = () => {
      controller.abort();
      warmedController?.abort();
    };
    request.once("aborted", abort);
    response.once("close", abort);
    try {
      if (!warmedResponse && session.warmedResponse) {
        await discardWarmedResponse(session);
      } else if (!warmedResponse && session.warmedResponseCleanup) {
        await session.warmedResponseCleanup;
      }
      const requestedRange =
        session.kind === "progressive-vod"
          ? parseByteRange(request.headers.range)
          : null;
      const continuous = continuousRoute && (!requestedRange || requestedRange.end === null);
      if (session.kind === "mpegts") {
        await this.host.streams.handleMpegTsStreamRequest(
          request,
          response,
          session,
          resource,
          controller,
          requestDiagnostics,
          warmedResponse?.response,
        );
        return;
      }
      if (session.kind === "dash") {
        await this.host.streams.handleDashResourceRequest(
          request,
          response,
          session,
          resource,
          controller,
          requestDiagnostics,
        );
        return;
      }
      if (requestedRange && request.method === "GET" && !continuous) {
        if (
          this.host.vodCache.serveProgressiveVodCache(
            session,
            resource,
            requestedRange,
            response,
          )
        ) {
          return;
        }
        await this.host.vodCache.waitForProgressiveVodPrefetch(resource, requestedRange);
        if (
          this.host.vodCache.serveProgressiveVodCache(
            session,
            resource,
            requestedRange,
            response,
          )
        ) {
          return;
        }
      }
      const { upstream, usedSuccessfulLiveManifestFallback } = await fetchRequestedResource({
        request,
        session,
        resource,
        requestedRange,
        continuous,
        warmedResponse: warmedResponse?.response,
        requestDiagnostics,
        signal: controller.signal,
        upstreamClient: this.host.upstream,
        vodCache: this.host.vodCache,
      });
      if (session.kind === "hls" && upstream.ok && isHttpUrl(upstream.url)) {
        // Keep live-playlist refreshes on the same redirected backend.
        // Re-resolving the Xtream URL can move between nodes whose
        // media sequences are out of order, which HLS.js treats as a
        // fatal level-parsing error. Progressive VOD is deliberately
        // different: Xtream providers often put a one-request token
        // in the redirect, so every range must resolve from the
        // original URL again.
        resource.url = upstream.url;
      }
      if (
        session.kind === "hls" &&
        (resource.isManifest ||
          isHlsManifest(
            upstream.headers.get("content-type"),
            upstream.url || resource.url,
          )) &&
        request.method === "GET"
      ) {
        resource.isManifest = true;
        const manifest = await upstream.text();
        serveHlsManifest({
          manifest,
          resource,
          upstream,
          response,
          usedSuccessfulLiveManifestFallback,
          localUrl: (target) => {
            const childId = addResource(session, target);
            return `http://127.0.0.1:${this.host.getPort()}/hls/${sessionId}/${childId}`;
          },
        });
        return;
      }
      const progressiveOpenRange =
        !continuous &&
        session.kind === "progressive-vod" &&
        requestedRange?.end === null &&
        request.method === "GET" &&
        upstream.status === 206 &&
        upstream.body
          ? parseContentRange(upstream.headers.get("content-range"))
          : null;
      if (
        progressiveOpenRange &&
        progressiveOpenRange.start <= requestedRange.start &&
        progressiveOpenRange.end >= requestedRange.start
      ) {
        await streamProgressiveOpenRange({
          request,
          response,
          abort,
          upstream,
          session,
          resource,
          openRange: progressiveOpenRange,
          requestDiagnostics,
          vodCache: this.host.vodCache,
        });
        return;
      }
      copyResponseHeaders(
        upstream,
        response,
        session.kind === "progressive-vod",
      );

      if (
        session.kind === "progressive-vod" &&
        !continuous &&
        requestedRange &&
        request.method === "GET" &&
        upstream.status === 206 &&
        upstream.body &&
        (requestedRange.end === null ||
          requestedRange.end - requestedRange.start + 1 <=
            PROGRESSIVE_VOD_MAX_CACHEABLE_REQUEST_BYTES)
      ) {
        await serveProgressiveRange({
          response,
          upstream,
          session,
          resource,
          requestedRange,
          requestDiagnostics,
          vodCache: this.host.vodCache,
        });
        return;
      }
      response.writeHead(upstream.status);
      if (request.method === "HEAD" || !upstream.body) {
        response.end();
        return;
      }
      await pipeUpstreamBody(upstream.body, response);
    } catch (error) {
      if (!requestDiagnostics.upstreamErrorRecorded) {
        this.host.getDiagnostics()?.record({
          event: "proxy-request-error",
          requestId: requestDiagnostics.requestId,
          sessionId: requestDiagnostics.sessionId,
          resourceId: requestDiagnostics.resourceId,
          sourceUrl: requestDiagnostics.sourceUrl,
          requestUrl: resource.url,
          requestHeaders: this.host.upstream.upstreamHeaders(session, resource.url, request.headers.range),
          phase: requestDiagnostics.phase,
          transport: "electron-main-fetch",
          resourceKind: requestDiagnostics.resourceKind,
          activeSessions: this.host.sessions.size,
          error,
        });
      }
      const responseStarted = response.headersSent;
      if (!responseStarted && !controller.signal.aborted && !response.destroyed) {
        response.removeHeader("content-length");
        response.removeHeader("content-range");
        response.writeHead(502);
      }
      if (responseStarted && session.kind === "progressive-vod" && !response.writableEnded) {
        // A truncated movie is a network failure, not a successful EOF.
        response.destroy();
      } else if (!response.writableEnded && !response.destroyed) response.end();
      void error;
    } finally {
      request.off("aborted", abort);
      response.off("close", abort);
      session.requests.delete(controller);
      if (warmedController) session.requests.delete(warmedController);
      session.activeHandlers.delete(handlerFinished);
      finishHandler();
    }
  }
}
