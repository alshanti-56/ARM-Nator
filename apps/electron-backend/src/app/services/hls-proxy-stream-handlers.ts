import {
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  Readable,
} from "node:stream";
import {
  MpegTsRemuxStartupError,
  relayMpegTsWithFfmpeg,
} from "./mpegts-remux-relay";
import {
  MPEGTS_UPSTREAM_IDLE_MS,
  MAX_DASH_LICENSE_REQUEST_BYTES,
  DASH_UPSTREAM_URI_HEADER,
  DASH_REQUEST_ID_HEADER,
  DASH_RESOURCE_KIND_HEADER,
  isHttpUrl,
  readIncomingBodyBounded,
} from "./hls-proxy-helpers";
import {
  copyResponseHeaders,
} from "./hls-proxy-headers";
import type {
  ProxyResource,
  ProxySession,
  ProxyRequestDiagnostics,
} from "./hls-proxy-types";
import type {
  HlsProxyUpstream,
} from "./hls-proxy-upstream";

/** Serves DASH resources and live MPEG-TS streams for proxy sessions. */
export class HlsProxyStreamHandlers {
  constructor(
    private readonly upstream: HlsProxyUpstream,
    private readonly getRemuxerPath: () => string | null,
  ) {}

  async handleDashResourceRequest(
    request: IncomingMessage,
    response: ServerResponse,
    session: ProxySession,
    resource: ProxyResource,
    controller: AbortController,
    requestDiagnostics: ProxyRequestDiagnostics,
  ): Promise<void> {
    let body: Buffer | undefined;
    if (request.method === "POST") {
      const incoming = await readIncomingBodyBounded(
        request,
        MAX_DASH_LICENSE_REQUEST_BYTES,
      );
      if (incoming === null) {
        response.writeHead(413).end();
        return;
      }
      body = incoming;
    }

    const headers = resource.isLicense
      ? {
        ...(resource.licenseHeaders ?? {}),
        ...(request.headers.accept ? { accept: request.headers.accept } : {}),
        ...(request.headers["content-type"]
          ? { "content-type": request.headers["content-type"] }
          : {}),
      }
      : this.upstream.upstreamHeaders(
        session,
        resource.url,
        typeof request.headers.range === "string"
          ? request.headers.range
          : undefined,
      );
    const upstream = await this.upstream.fetchUpstream(
      requestDiagnostics,
      "initial",
      resource.url,
      {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body: body as unknown as BodyInit }),
        redirect: "follow",
        signal: controller.signal,
      },
      !resource.isLicense,
      resource.isLicense ? new URL(resource.url).origin : undefined,
    );

    copyResponseHeaders(upstream, response, true);
    response.setHeader(DASH_REQUEST_ID_HEADER, requestDiagnostics.requestId);
    response.setHeader(
      DASH_RESOURCE_KIND_HEADER,
      resource.resourceKind ?? "unknown",
    );
    if (!resource.isLicense && isHttpUrl(upstream.url)) {
      response.setHeader(DASH_UPSTREAM_URI_HEADER, upstream.url);
    }
    response.writeHead(upstream.status);

    if (request.method === "HEAD" || !upstream.body) {
      await upstream.body?.cancel().catch(() => undefined);
      response.end();
      return;
    }

    const stream = Readable.fromWeb(upstream.body as never);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        stream.off("error", fail);
        response.off("error", fail);
        response.off("close", close);
        response.off("finish", finish);
      };
      const finish = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const close = () => {
        if (response.writableFinished) finish();
        else fail(new Error("DASH client closed the response."));
      };
      stream.once("error", fail);
      response.once("error", fail);
      response.once("close", close);
      response.once("finish", finish);
      if (response.destroyed) {
        close();
        return;
      }
      if (response.writableFinished) {
        finish();
        return;
      }
      stream.pipe(response);
    });
  }

  /**
   * Keep one renderer response and one FFmpeg output muxer alive while the
   * authenticated upstream is reopened behind it. The relay drops partial TS
   * packets at connection boundaries; FFmpeg regenerates timing, PSI tables,
   * and continuity counters before bytes reach mpegts.js. If the portable
   * remuxer is unavailable, preserve EOF and let the renderer's watchdog use
   * its clean-remount fallback.
   */
  async handleMpegTsStreamRequest(
    request: IncomingMessage,
    response: ServerResponse,
    session: ProxySession,
    resource: ProxyResource,
    controller: AbortController,
    requestDiagnostics: ProxyRequestDiagnostics,
    warmedResponse?: Response,
  ): Promise<void> {
    const upstream = warmedResponse ?? await this.upstream.fetchUpstream(
      requestDiagnostics,
      "initial",
      resource.url,
      {
        method: request.method,
        headers: this.upstream.upstreamHeaders(session, resource.url, request.headers.range),
        redirect: "follow",
        signal: controller.signal,
      },
    );
    if (request.method === "HEAD" || !upstream.body) {
      copyResponseHeaders(upstream, response);
      response.writeHead(upstream.status);
      response.end();
      return;
    }

    if (session.isLive && upstream.ok && this.getRemuxerPath()) {
      try {
        const relayResult = await relayMpegTsWithFfmpeg({
          ffmpegPath: this.getRemuxerPath(),
          firstUpstream: upstream,
          reopenUpstream: (signal) =>
            this.upstream.fetchUpstream(
              requestDiagnostics,
              "stream-reopen",
              resource.url,
              {
                method: request.method,
                headers: this.upstream.upstreamHeaders(
                  session,
                  resource.url,
                  request.headers.range,
                ),
                redirect: "follow",
                signal,
              },
            ),
          output: response,
          signal: controller.signal,
          onActivity: () => {
            session.lastUsedAt = Date.now();
          },
          onStarted: () => {
            response.setHeader("Content-Type", "video/mp2t");
            response.removeHeader("Content-Length");
            response.removeHeader("Content-Range");
            response.writeHead(200);
          },
          onUpstreamConnected: (connection) => {
            if (connection > 1) {
              console.info(
                `[MPEG-TS relay] Reopened upstream connection ${connection}.`,
              );
            }
          },
        });
        if (relayResult.stderr) {
          const summary = `[MPEG-TS relay] FFmpeg exited after ${relayResult.upstreamConnections} upstream connection(s), produced=${relayResult.outputBytes} byte(s), delivered=${relayResult.rendererBytes} byte(s), rendererDisconnected=${relayResult.rendererDisconnected}`;
          if (
            relayResult.rendererDisconnected &&
            relayResult.rendererBytes > 0
          ) {
            const diagnosticLines = relayResult.stderr
              .split(/\r?\n/)
              .filter(Boolean).length;
            console.info(
              `${summary}; recovered ${diagnosticLines} provider-stream warning line(s).`,
            );
          } else {
            console.warn(`${summary}: ${relayResult.stderr}`);
          }
        }
        if (!response.writableEnded && !response.destroyed) {
          response.end();
        }
        return;
      } catch (error) {
        if (!(error instanceof MpegTsRemuxStartupError)) {
          throw error;
        }
        // The upstream body is untouched when process startup fails, so the
        // raw EOF-preserving fallback can still serve this request.
      }
    }

    copyResponseHeaders(upstream, response);
    response.writeHead(upstream.status);
    await this.pipeMpegTsBody(upstream.body, response, session);
    if (!response.writableEnded && !response.destroyed) {
      response.end();
    }
  }

  pipeMpegTsBody(
    upstreamBody: ReadableStream<Uint8Array>,
    response: ServerResponse,
    session: ProxySession,
  ): Promise<number> {
    const body = Readable.fromWeb(upstreamBody as never);
    return new Promise<number>((resolve, reject) => {
      let streamedBytes = 0;
      let settled = false;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (idleTimer !== undefined) {
          clearTimeout(idleTimer);
          idleTimer = undefined;
        }
        body.off("data", onData);
        body.off("end", onEnd);
        body.off("error", onError);
        response.off("error", onError);
        response.off("close", onClose);
      };
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve(streamedBytes);
      };
      const onData = (chunk: Buffer | Uint8Array | string) => {
        streamedBytes += Buffer.byteLength(chunk);
        session.lastUsedAt = Date.now();
        armIdleTimer();
      };
      const onEnd = () => finish();
      const onError = (error: Error) => finish(error);
      const onIdle = () => {
        body.unpipe(response);
        body.destroy();
        finish();
      };
      const armIdleTimer = () => {
        if (idleTimer !== undefined) {
          clearTimeout(idleTimer);
        }
        idleTimer = setTimeout(onIdle, MPEGTS_UPSTREAM_IDLE_MS);
      };
      const onClose = () => {
        body.unpipe(response);
        body.destroy();
        finish();
      };

      body.on("data", onData);
      body.once("end", onEnd);
      body.once("error", onError);
      response.once("error", onError);
      response.once("close", onClose);
      armIdleTimer();
      body.pipe(response, { end: false });
    });
  }
}
