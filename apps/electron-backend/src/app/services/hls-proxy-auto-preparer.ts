import { assertProxyOwner } from "./hls-proxy-dash-registry";
import type {
  PlaybackRequestPolicy,
} from "@arm-nator/shared/interfaces";
import {
  inspectResponseForMedia,
  MediaInspectionError,
  type AutoPlaybackFormat,
  type InspectedMediaContainer,
} from "./media-response-inspection";
import {
  type PlaybackDiagnosticsStore,
} from "./playback-diagnostics.service";
import {
  AUTO_WARM_RESPONSE_TTL_MS,
  opaqueId,
} from "./hls-proxy-helpers";
import {
  sanitizeHlsProxyHeaders,
  sanitizeMpegTsProxyHeaders,
} from "./hls-proxy-headers";
import type {
  HlsProxySession,
  HlsProxySessionInput,
  AutoPlaybackProxySession,
  ProxySession,
  ProxyRequestDiagnostics,
  AutoPlaybackAttempt,
} from "./hls-proxy-types";
import {
  HlsProxyUpstream,
} from "./hls-proxy-upstream";
import {
  discardWarmedResponse,
} from "./hls-proxy-warmed-response";

export interface AutoPreparerHost {
  readonly sessions: ReadonlyMap<string, ProxySession>;
  readonly upstream: HlsProxyUpstream;
  getDiagnostics(): PlaybackDiagnosticsStore | undefined;
  getStartupHeaderTimeoutMs(): number;
  getStartupPrefixTimeoutMs(): number;
  getRemuxerPath(): string | null;
  createProxySession(kind: ProxySession["kind"], input: HlsProxySessionInput): Promise<HlsProxySession>;
  releaseSessionAndWait(id: string, ownerId?: number): Promise<void>;
  /** True while a session still exists or is being released. */
  isSessionCleanupPending(id: string): boolean;
}

/**
 * Prepares an Auto playback attempt: opens a provisional session, checks what
 * the provider really sends (format, live or not) within startup deadlines,
 * and keeps the first response warm for the player.
 */
export class HlsProxyAutoPreparer {
  private readonly attempts = new Map<string, AutoPlaybackAttempt>();

  constructor(private readonly host: AutoPreparerHost) {}

  createAutoSession(
    url: string,
    headers?: Record<string, string>,
    isLive = true,
    attemptId?: string,
    requestPolicy?: PlaybackRequestPolicy,
    ownerId?: number,
  ): Promise<AutoPlaybackProxySession> {
    if (attemptId && this.attempts.has(attemptId)) {
      return Promise.reject(new Error("An automatic playback attempt with this ID is already active."));
    }
    const attempt: AutoPlaybackAttempt = { attemptId, ownerId, cancelled: false };
    if (attemptId) this.attempts.set(attemptId, attempt);
    const operation = this.prepareAutoSession(
      url,
      headers,
      isLive,
      attempt,
      requestPolicy,
    ).then(
      (result) => {
        attempt.sessionId = result.id;
        return result;
      },
      (error: unknown) => {
        if (attemptId) {
          const mappedAttempt = this.attempts.get(attemptId);
          const sessionId = attempt.sessionId;
          const cleanupStillOwned = sessionId !== undefined &&
            this.host.isSessionCleanupPending(sessionId);
          if (cleanupStillOwned) {
            if (mappedAttempt === undefined || mappedAttempt === attempt) {
              this.attempts.set(attemptId, attempt);
            }
          } else if (mappedAttempt === attempt) {
            this.attempts.delete(attemptId);
          }
        }
        throw error;
      },
    );
    attempt.promise = operation;
    return operation;
  }

  async cancelAutoSession(attemptId: string, ownerId?: number): Promise<void> {
    const attempt = this.attempts.get(attemptId);
    if (!attempt) return;
    assertProxyOwner(attempt.ownerId, ownerId, `automatic playback attempt ${attemptId}`);
    attempt.cancelled = true;
    attempt.controller?.abort();
    await attempt.promise?.then(() => undefined, () => undefined);
    if (attempt.sessionId) await this.host.releaseSessionAndWait(attempt.sessionId);
    const cleanupStillOwned = attempt.sessionId !== undefined &&
      this.host.isSessionCleanupPending(attempt.sessionId);
    if (cleanupStillOwned) {
      throw new Error(`Automatic playback attempt ${attemptId} still owns a proxy session cleanup.`);
    }
    if (this.attempts.get(attemptId) === attempt) this.attempts.delete(attemptId);
  }

  assertAttemptOwner(attemptId: string, ownerId: number): void {
    const attempt = this.attempts.get(attemptId);
    if (!attempt) return;
    assertProxyOwner(attempt.ownerId, ownerId, `automatic playback attempt ${attemptId}`);
  }

  /** Drops the attempts that owned a released session. */
  forgetSession(sessionId: string): void {
    for (const [attemptId, attempt] of this.attempts) {
      if (attempt.sessionId === sessionId) this.attempts.delete(attemptId);
    }
  }

  async prepareAutoSession(
    url: string,
    headers: Record<string, string> | undefined,
    isLive: boolean,
    attempt: AutoPlaybackAttempt,
    requestPolicy?: PlaybackRequestPolicy,
  ): Promise<AutoPlaybackProxySession> {
    const provisional = await this.host.createProxySession("mpegts", {
      url,
      headers,
      isLive,
      requestPolicy,
      ownerId: attempt.ownerId,
    });
    attempt.sessionId = provisional.id;
    const session = this.host.sessions.get(provisional.id);
    const rootId = session?.resourceIds.get(url);
    const resource = rootId && session?.resources.get(rootId);
    if (!session || !rootId || !resource) {
      throw new Error("Unable to prepare the automatic playback proxy session.");
    }
    if (attempt.cancelled) {
      await this.host.releaseSessionAndWait(provisional.id);
      throw new MediaInspectionError("cancelled", null, "Media inspection was cancelled.");
    }

    const controller = new AbortController();
    attempt.controller = controller;
    session.requests.add(controller);
    let finishInspection!: () => void;
    const inspectionFinished = new Promise<void>((resolve) => { finishInspection = resolve; });
    session.activeHandlers.add(inspectionFinished);
    let inspectionFinishedSignaled = false;
    const completeInspection = () => {
      if (inspectionFinishedSignaled) return;
      inspectionFinishedSignaled = true;
      session.activeHandlers.delete(inspectionFinished);
      finishInspection();
    };
    const requestDiagnostics: ProxyRequestDiagnostics = {
      requestId: opaqueId(16),
      sessionId: provisional.id,
      resourceId: rootId,
      sourceUrl: session.sourceUrl,
      resourceKind: "auto-inspection",
      phase: "auto-inspection",
      upstreamErrorRecorded: false,
    };
    let headerTimedOut = false;
    let inspectionRecorded = false;
    let headerTimer: ReturnType<typeof setTimeout> | undefined;
    const headerTimeout = new Promise<never>((_resolve, reject) => {
      headerTimer = setTimeout(() => {
        headerTimedOut = true;
        const error = new MediaInspectionError(
          "startup-timeout",
          null,
          `The source did not return response headers within ${this.host.getStartupHeaderTimeoutMs()} ms.`,
        );
        controller.abort(error);
        reject(error);
      }, this.host.getStartupHeaderTimeoutMs());
      headerTimer.unref?.();
    });

    let upstream: Response | undefined;
    try {
      const fetchStartupResponse = (phase: string): Promise<Response> => this.host.upstream.fetchUpstream(
        requestDiagnostics,
        phase,
        url,
        {
          method: "GET",
          headers: this.host.upstream.upstreamHeaders(session, url, undefined),
          redirect: "follow",
          signal: controller.signal,
        },
      );
      upstream = await Promise.race([fetchStartupResponse("auto-inspection"), headerTimeout]);
      if (upstream.status === 401) {
        const getSetCookie = (upstream.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
        const setCookieHeaders = getSetCookie?.call(upstream.headers);
        const responseUrl = upstream.url || url;
        const learnedCookie = setCookieHeaders?.length
          ? await Promise.race([
            session.cookies.getCookieHeader(responseUrl, false),
            headerTimeout,
          ])
          : undefined;
        if (learnedCookie && !attempt.cancelled && this.host.sessions.has(provisional.id)) {
          await Promise.race([
            upstream.body?.cancel() ?? Promise.resolve(),
            headerTimeout,
          ]);
          if (attempt.cancelled || !this.host.sessions.has(provisional.id)) {
            throw new MediaInspectionError("cancelled", upstream.status, "Media inspection was cancelled.");
          }
          upstream = await Promise.race([
            fetchStartupResponse("auto-cookie-challenge-retry"),
            headerTimeout,
          ]);
        }
      }
      if (headerTimer !== undefined) clearTimeout(headerTimer);
      headerTimer = undefined;

      const inspected = await inspectResponseForMedia(upstream, url, {
        prefixTimeoutMs: this.host.getStartupPrefixTimeoutMs(),
        signal: controller.signal,
        onTimeout: () => controller.abort(),
      });
      if (attempt.cancelled || !this.host.sessions.has(provisional.id)) {
        await inspected.response.body?.cancel().catch(() => undefined);
        throw new MediaInspectionError("cancelled", inspected.response.status, "Media inspection was cancelled.");
      }

      session.kind = inspected.media.format === "hls"
        ? "hls"
        : inspected.media.format === "mpegts"
          ? "mpegts"
          : inspected.media.format === "dash"
            ? "dash"
          : "progressive-vod";
      session.headers = session.kind === "mpegts"
        ? sanitizeMpegTsProxyHeaders(headers)
        : sanitizeHlsProxyHeaders(headers);
      resource.isManifest = inspected.media.format === "hls";
      if (inspected.media.format === "dash") {
        resource.resourceKind = "manifest";
      }
      this.recordAutoInspection(
        session,
        requestDiagnostics,
        inspected.media.format,
        inspected.media.container,
        inspected.response.status,
      );
      inspectionRecorded = true;
      session.warmedResponse = {
        resourceId: rootId,
        sourceUrl: url,
        method: "GET",
        range: undefined,
        response: inspected.response,
        controller,
        requestDiagnostics,
        expiresTimer: setTimeout(() => {
          void discardWarmedResponse(session);
        }, AUTO_WARM_RESPONSE_TTL_MS),
      };
      session.warmedResponse.expiresTimer.unref?.();
      const route = session.kind === "hls"
        ? "hls"
        : session.kind === "progressive-vod"
          ? "media"
          : session.kind === "dash"
            ? "dash"
            : "stream";
      completeInspection();
      return {
        id: provisional.id,
        url: provisional.url.replace(/\/(?:hls|media|stream)\//, `/${route}/`),
        format: inspected.media.format,
        ...(inspected.media.container ? { container: inspected.media.container } : {}),
        ...(inspected.media.mimeType ? { mimeType: inspected.media.mimeType } : {}),
        ...(inspected.media.videoCodecs ? { videoCodecs: inspected.media.videoCodecs } : {}),
        ...(inspected.media.audioCodecs ? { audioCodecs: inspected.media.audioCodecs } : {}),
        ...(inspected.media.audioOnly !== undefined ? { audioOnly: inspected.media.audioOnly } : {}),
        ...(inspected.media.encrypted !== undefined ? { encrypted: inspected.media.encrypted } : {}),
        processingMode:
          inspected.media.format === "mpegts" && isLive && this.host.getRemuxerPath()
            ? "remux"
            : "proxy",
      };
    } catch (error) {
      completeInspection();
      if (headerTimer !== undefined) clearTimeout(headerTimer);
      if (error instanceof MediaInspectionError && !inspectionRecorded) {
        this.recordAutoInspection(
          session,
          requestDiagnostics,
          error.format ?? "unknown",
          undefined,
          error.status,
          error.code,
        );
      }
      if (upstream?.body) void upstream.body.cancel().catch(() => undefined);
      await this.host.releaseSessionAndWait(provisional.id);
      if (attempt.cancelled && !(error instanceof MediaInspectionError && error.code === "unsupported-dash")) {
        throw new MediaInspectionError("cancelled", error instanceof MediaInspectionError ? error.status : null, "Media inspection was cancelled.", { cause: error });
      }
      if (headerTimedOut) {
        throw new MediaInspectionError("startup-timeout", null, `The source did not return response headers within ${this.host.getStartupHeaderTimeoutMs()} ms.`, { cause: error });
      }
      throw error;
    } finally {
      completeInspection();
      if (headerTimer !== undefined) clearTimeout(headerTimer);
      if (!session.warmedResponse || session.warmedResponse.controller !== controller) {
        session.requests.delete(controller);
      }
      if (attempt.controller === controller && !session.warmedResponse) {
        attempt.controller = undefined;
      }
    }
  }

  recordAutoInspection(
    session: ProxySession,
    context: ProxyRequestDiagnostics,
    format: AutoPlaybackFormat,
    container: InspectedMediaContainer | undefined,
    status: number | null,
    reason?: string,
  ): void {
    this.host.getDiagnostics()?.record({
      event: "auto-media-inspected",
      requestId: context.requestId,
      sourceUrl: session.sourceUrl,
      status: status ?? undefined,
      sessionId: context.sessionId,
      resourceId: context.resourceId,
      phase: "auto-inspection",
      transport: "electron-main-fetch",
      resourceKind: "auto-inspection",
      activeSessions: this.host.sessions.size,
      details: [
        `format=${format}`,
        ...(container ? [`container=${container}`] : []),
        ...(reason ? [`reason=${reason}`] : []),
      ].join(";"),
    });
  }
}
