import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  Readable,
} from "node:stream";
import type {
  PlaybackRequestPolicy,
  PlaybackResourceKind,
} from "@arm-nator/shared/interfaces";
import {
  resolveMpegTsRemuxerPath,
} from "./mpegts-remux-runtime";
import {
  PlaybackCookieSession,
} from "./playback-cookie-session";
import {
  playbackAccountProfiles,
} from "./playback-account-profile.service";
import {
  inspectResponseForMedia,
  MediaInspectionError,
  type AutoPlaybackFormat,
  type InspectedMediaContainer,
} from "./media-response-inspection";
import {
  playbackDiagnostics,
  type PlaybackDiagnosticsStore,
} from "./playback-diagnostics.service";
import {
  SESSION_IDLE_MS,
  SESSION_SWEEP_MS,
  PROGRESSIVE_VOD_PREFETCH_BYTES,
  PROGRESSIVE_VOD_MAX_CACHE_BYTES,
  PROGRESSIVE_VOD_MAX_CACHEABLE_REQUEST_BYTES,
  AUTO_WARM_RESPONSE_TTL_MS,
  DEFAULT_AUTO_STARTUP_TIMEOUT_MS,
  DEFAULT_RELEASE_TEARDOWN_TIMEOUT_MS,
  MAX_DASH_RESOURCES_PER_SESSION,
  DASH_UPSTREAM_URI_HEADER,
  DASH_REQUEST_ID_HEADER,
  DASH_RESOURCE_KIND_HEADER,
  readResponseBodyBounded,
  destroyReadableAndWait,
  isHttpUrl,
  opaqueId,
  parseByteRange,
  parseContentRange,
} from "./hls-proxy-helpers";
import {
  sanitizeHlsProxyHeaders,
  sanitizeMpegTsProxyHeaders,
  sanitizeLicenseHeaders,
  isAllowedRendererOrigin,
  copyResponseHeaders,
} from "./hls-proxy-headers";
import {
  isHlsManifest,
  isDashManifestUrl,
  shouldRefreshLiveManifest,
  addLiveManifestRefreshNonce,
  serveHlsManifest,
} from "./hls-proxy-manifest";
import type {
  HlsProxySession,
  HlsProxySessionInput,
  ProgressiveVodProxySession,
  MpegTsProxySession,
  DashProxySession,
  AutoPlaybackProxySession,
  ProxySession,
  ProxyRequestDiagnostics,
  AutoPlaybackAttempt,
  HlsPlaybackProxyServiceOptions,
} from "./hls-proxy-types";

export type {
  HlsProxySession,
  HlsProxySessionInput,
  ProgressiveVodProxySession,
  MpegTsProxySession,
  DashProxySession,
  AutoPlaybackProxySession,
  HlsPlaybackProxyServiceOptions,
} from "./hls-proxy-types";
export {
  sanitizeHlsProxyHeaders,
  sanitizeMpegTsProxyHeaders,
} from "./hls-proxy-headers";
export {
  resolveHlsProxyTarget,
  rewriteHlsManifest,
} from "./hls-proxy-manifest";

import { HlsProxyUpstream } from "./hls-proxy-upstream";
import { streamProgressiveOpenRange } from "./hls-proxy-vod-stream";
import { HlsProxyVodCache } from "./hls-proxy-vod-cache";
import { HlsProxyStreamHandlers } from "./hls-proxy-stream-handlers";

export class HlsPlaybackProxyService {
  private readonly sessions = new Map<string, ProxySession>();
  private server: Server | null = null;
  private port: number | null = null;
  private serverStartup: Promise<void> | null = null;
  private shuttingDown = false;
  private shutdownPromise: Promise<void> | null = null;
  private readonly mpegTsRemuxerPath: string | null;
  private readonly diagnostics: PlaybackDiagnosticsStore | undefined;
  private readonly startupHeaderTimeoutMs: number;
  private readonly startupPrefixTimeoutMs: number;
  private readonly releaseTeardownTimeoutMs: number;
  private readonly autoAttempts = new Map<string, AutoPlaybackAttempt>();
  private readonly releaseOperations = new Map<string, Promise<void>>();
  private readonly releaseContexts = new Map<string, ProxySession>();
  private readonly unsubscribeAccountInvalidation: () => void;
  private readonly upstream = new HlsProxyUpstream(this.sessions, () => this.diagnostics);
  private readonly vodCache = new HlsProxyVodCache(this.sessions, this.upstream);
  private readonly streams = new HlsProxyStreamHandlers(this.upstream, () => this.mpegTsRemuxerPath);
  private readonly sweepTimer = setInterval(
    () => this.sweepExpiredSessions(),
    SESSION_SWEEP_MS,
  );

  constructor(options: HlsPlaybackProxyServiceOptions = {}) {
    this.mpegTsRemuxerPath =
      options.mpegTsRemuxerPath === undefined
        ? resolveMpegTsRemuxerPath()
        : options.mpegTsRemuxerPath;
    this.diagnostics = options.diagnostics ?? undefined;
    this.startupHeaderTimeoutMs = options.startupHeaderTimeoutMs ?? DEFAULT_AUTO_STARTUP_TIMEOUT_MS;
    this.startupPrefixTimeoutMs = options.startupPrefixTimeoutMs ?? DEFAULT_AUTO_STARTUP_TIMEOUT_MS;
    this.releaseTeardownTimeoutMs = options.releaseTeardownTimeoutMs ?? DEFAULT_RELEASE_TEARDOWN_TIMEOUT_MS;
    this.unsubscribeAccountInvalidation = playbackAccountProfiles.onInvalidated(
      (accountRef) => {
        for (const [id, session] of this.sessions) {
          if (
            accountRef === undefined ||
            session.requestPolicy.accountRef === accountRef
          ) {
            this.releaseSession(id);
          }
        }
      },
    );
    this.sweepTimer.unref();
  }

  async createSession(input: HlsProxySessionInput): Promise<HlsProxySession> {
    return this.createProxySession("hls", input);
  }

  async createProgressiveVodSession(
    input: HlsProxySessionInput,
  ): Promise<ProgressiveVodProxySession> {
    return this.createProxySession("progressive-vod", input);
  }

  async createMpegTsSession(
    input: HlsProxySessionInput,
  ): Promise<MpegTsProxySession> {
    return this.createProxySession("mpegts", input);
  }

  async createDashSession(input: HlsProxySessionInput): Promise<DashProxySession> {
    return this.createProxySession("dash", input);
  }

  registerDashResource(
    sessionId: string,
    targetUrl: string,
    resourceKind: PlaybackResourceKind = "unknown",
    ownerId?: number,
  ): string {
    const session = this.requireDashSession(sessionId, ownerId);
    if (
      !["manifest", "playlist", "segment", "encryption-key", "license", "unknown"]
        .includes(resourceKind)
    ) {
      throw new Error("The DASH resource kind is invalid.");
    }
    if (!isHttpUrl(targetUrl)) {
      throw new Error("A DASH proxy resource must use an HTTP(S) URL.");
    }
    const key = `dash:${resourceKind}:${targetUrl}`;
    const existingId = session.resourceIds.get(key);
    if (existingId && session.resources.has(existingId)) {
      return this.localDashUrl(sessionId, existingId);
    }
    if (session.resources.size >= MAX_DASH_RESOURCES_PER_SESSION) {
      const rootId = session.resourceIds.get(session.sourceUrl);
      const evictable = [...session.resources.entries()].find(([id, resource]) =>
        id !== rootId &&
        !resource.isLicense &&
        resource.resourceKind !== "manifest" &&
        resource.resourceKind !== "playlist"
      );
      if (!evictable) {
        throw new Error("The DASH proxy resource registry is full.");
      }
      const [evictedId] = evictable;
      session.resources.delete(evictedId);
      for (const [key, id] of session.resourceIds) {
        if (id === evictedId) session.resourceIds.delete(key);
      }
    }
    const resourceId = opaqueId(16);
    session.resourceIds.set(key, resourceId);
    session.resources.set(resourceId, {
      url: targetUrl,
      resourceKind,
      isManifest: resourceKind === "manifest" || resourceKind === "playlist",
    });
    return this.localDashUrl(sessionId, resourceId);
  }

  registerDashLicense(
    sessionId: string,
    licenseUrl: string,
    licenseHeaders?: Record<string, string>,
    ownerId?: number,
  ): string {
    const session = this.requireDashSession(sessionId, ownerId);
    if (session.requestPolicy.licenseProxy !== true) {
      throw new Error("The DASH license relay was not selected for this playback attempt.");
    }
    if (!isHttpUrl(licenseUrl)) {
      throw new Error("A DASH license endpoint must use an HTTP(S) URL.");
    }
    const resourceId = opaqueId(16);
    session.resources.set(resourceId, {
      url: licenseUrl,
      resourceKind: "license",
      isLicense: true,
      licenseHeaders: sanitizeLicenseHeaders(licenseHeaders),
    });
    return this.localDashUrl(sessionId, resourceId);
  }

  assertSessionOwner(sessionId: string, ownerId: number): void {
    const session = this.sessions.get(sessionId) ?? this.releaseContexts.get(sessionId);
    if (!session) {
      throw new Error("Playback proxy session does not exist.");
    }
    this.assertOwner(session.ownerId, ownerId, `playback proxy session ${sessionId}`);
  }

  assertAttemptOwner(attemptId: string, ownerId: number): void {
    const attempt = this.autoAttempts.get(attemptId);
    if (!attempt) return;
    this.assertOwner(attempt.ownerId, ownerId, `automatic playback attempt ${attemptId}`);
  }

  private requireDashSession(sessionId: string, ownerId?: number): ProxySession {
    const session = this.sessions.get(sessionId);
    if (!session || session.kind !== "dash") {
      throw new Error("DASH proxy session does not exist.");
    }
    if (ownerId !== undefined) {
      this.assertOwner(session.ownerId, ownerId, `DASH proxy session ${sessionId}`);
    }
    return session;
  }

  private assertOwner(expectedOwnerId: number | undefined, actualOwnerId: number | undefined, label: string): void {
    if (expectedOwnerId !== undefined && expectedOwnerId !== actualOwnerId) {
      throw new Error(`${label} belongs to another renderer.`);
    }
  }

  private localDashUrl(sessionId: string, resourceId: string): string {
    if (this.port === null) {
      throw new Error("The DASH proxy is not available.");
    }
    return `http://127.0.0.1:${this.port}/dash/${sessionId}/${resourceId}`;
  }

  createAutoSession(
    url: string,
    headers?: Record<string, string>,
    isLive = true,
    attemptId?: string,
    requestPolicy?: PlaybackRequestPolicy,
    ownerId?: number,
  ): Promise<AutoPlaybackProxySession> {
    if (attemptId && this.autoAttempts.has(attemptId)) {
      return Promise.reject(new Error("An automatic playback attempt with this ID is already active."));
    }
    const attempt: AutoPlaybackAttempt = { attemptId, ownerId, cancelled: false };
    if (attemptId) this.autoAttempts.set(attemptId, attempt);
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
          const mappedAttempt = this.autoAttempts.get(attemptId);
          const sessionId = attempt.sessionId;
          const cleanupStillOwned = sessionId !== undefined &&
            (this.sessions.has(sessionId) || this.releaseOperations.has(sessionId));
          if (cleanupStillOwned) {
            if (mappedAttempt === undefined || mappedAttempt === attempt) {
              this.autoAttempts.set(attemptId, attempt);
            }
          } else if (mappedAttempt === attempt) {
            this.autoAttempts.delete(attemptId);
          }
        }
        throw error;
      },
    );
    attempt.promise = operation;
    return operation;
  }

  async cancelAutoSession(attemptId: string, ownerId?: number): Promise<void> {
    const attempt = this.autoAttempts.get(attemptId);
    if (!attempt) return;
    this.assertOwner(attempt.ownerId, ownerId, `automatic playback attempt ${attemptId}`);
    attempt.cancelled = true;
    attempt.controller?.abort();
    await attempt.promise?.then(() => undefined, () => undefined);
    if (attempt.sessionId) await this.releaseSessionAndWait(attempt.sessionId);
    const cleanupStillOwned = attempt.sessionId !== undefined &&
      (this.sessions.has(attempt.sessionId) || this.releaseOperations.has(attempt.sessionId));
    if (cleanupStillOwned) {
      throw new Error(`Automatic playback attempt ${attemptId} still owns a proxy session cleanup.`);
    }
    if (this.autoAttempts.get(attemptId) === attempt) this.autoAttempts.delete(attemptId);
  }

  private async prepareAutoSession(
    url: string,
    headers: Record<string, string> | undefined,
    isLive: boolean,
    attempt: AutoPlaybackAttempt,
    requestPolicy?: PlaybackRequestPolicy,
  ): Promise<AutoPlaybackProxySession> {
    const provisional = await this.createProxySession("mpegts", {
      url,
      headers,
      isLive,
      requestPolicy,
      ownerId: attempt.ownerId,
    });
    attempt.sessionId = provisional.id;
    const session = this.sessions.get(provisional.id);
    const rootId = session?.resourceIds.get(url);
    const resource = rootId && session?.resources.get(rootId);
    if (!session || !rootId || !resource) {
      throw new Error("Unable to prepare the automatic playback proxy session.");
    }
    if (attempt.cancelled) {
      await this.releaseSessionAndWait(provisional.id);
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
          `The source did not return response headers within ${this.startupHeaderTimeoutMs} ms.`,
        );
        controller.abort(error);
        reject(error);
      }, this.startupHeaderTimeoutMs);
      headerTimer.unref?.();
    });

    let upstream: Response | undefined;
    try {
      const fetchStartupResponse = (phase: string): Promise<Response> => this.upstream.fetchUpstream(
        requestDiagnostics,
        phase,
        url,
        {
          method: "GET",
          headers: this.upstream.upstreamHeaders(session, url, undefined),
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
        if (learnedCookie && !attempt.cancelled && this.sessions.has(provisional.id)) {
          await Promise.race([
            upstream.body?.cancel() ?? Promise.resolve(),
            headerTimeout,
          ]);
          if (attempt.cancelled || !this.sessions.has(provisional.id)) {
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
        prefixTimeoutMs: this.startupPrefixTimeoutMs,
        signal: controller.signal,
        onTimeout: () => controller.abort(),
      });
      if (attempt.cancelled || !this.sessions.has(provisional.id)) {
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
          void this.discardWarmedResponse(session);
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
          inspected.media.format === "mpegts" && isLive && this.mpegTsRemuxerPath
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
      await this.releaseSessionAndWait(provisional.id);
      if (attempt.cancelled && !(error instanceof MediaInspectionError && error.code === "unsupported-dash")) {
        throw new MediaInspectionError("cancelled", error instanceof MediaInspectionError ? error.status : null, "Media inspection was cancelled.", { cause: error });
      }
      if (headerTimedOut) {
        throw new MediaInspectionError("startup-timeout", null, `The source did not return response headers within ${this.startupHeaderTimeoutMs} ms.`, { cause: error });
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

  private recordAutoInspection(
    session: ProxySession,
    context: ProxyRequestDiagnostics,
    format: AutoPlaybackFormat,
    container: InspectedMediaContainer | undefined,
    status: number | null,
    reason?: string,
  ): void {
    this.diagnostics?.record({
      event: "auto-media-inspected",
      requestId: context.requestId,
      sourceUrl: session.sourceUrl,
      status: status ?? undefined,
      sessionId: context.sessionId,
      resourceId: context.resourceId,
      phase: "auto-inspection",
      transport: "electron-main-fetch",
      resourceKind: "auto-inspection",
      activeSessions: this.sessions.size,
      details: [
        `format=${format}`,
        ...(container ? [`container=${container}`] : []),
        ...(reason ? [`reason=${reason}`] : []),
      ].join(";"),
    });
  }

  private async createProxySession(
    kind: ProxySession["kind"],
    input: HlsProxySessionInput,
  ): Promise<HlsProxySession> {
    if (this.shuttingDown) {
      throw new Error("The playback proxy is shutting down.");
    }
    if (!isHttpUrl(input.url)) {
      throw new Error(
        "A playback proxy session requires an HTTP(S) source URL.",
      );
    }
    await this.ensureServer();
    if (this.shuttingDown || this.port === null) {
      throw new Error("The playback proxy is shutting down.");
    }
    const id = opaqueId();
    const rootId = opaqueId(16);
    const sourceOrigin = new URL(input.url).origin;
    const headers =
      kind === "mpegts"
        ? sanitizeMpegTsProxyHeaders(input.headers)
        : sanitizeHlsProxyHeaders(input.headers);
    const profile = input.requestPolicy?.accountRef
      ? playbackAccountProfiles.snapshot(input.requestPolicy.accountRef)
      : {};
    const session: ProxySession = {
      kind,
      isLive: input.isLive ?? true,
      sourceUrl: input.url,
      sourceOrigin,
      headers,
      requestPolicy: { ...input.requestPolicy },
      ...(input.ownerId === undefined ? {} : { ownerId: input.ownerId }),
      ...(input.requestPolicy?.loginCookies && profile.cookies
        ? { loginCookieJar: profile.cookies }
        : {}),
      ...(input.requestPolicy?.portalCredentials && profile.portalCredentials
        ? { portalCredentials: profile.portalCredentials }
        : {}),
      ...(input.requestPolicy?.portalCredentials && profile.portalHeaders
        ? { portalHeaders: profile.portalHeaders }
        : {}),
      cookies: new PlaybackCookieSession(sourceOrigin, headers.cookie),
      resources: new Map([
        [
          rootId,
          {
            url: input.url,
            fallbackUrl: input.url,
            isManifest:
              (kind === "hls" && isHlsManifest(null, input.url)) ||
              (kind === "dash" && isDashManifestUrl(input.url)),
            ...(kind === "dash" ? { resourceKind: "manifest" as const } : {}),
          },
        ],
      ]),
      resourceIds: new Map([[input.url, rootId]]),
      requests: new Set(),
      activeHandlers: new Set(),
      lastUsedAt: Date.now(),
    };
    this.sessions.set(id, session);
    this.diagnostics?.record({
      event: "proxy-session-created",
      operation: "session-create",
      sessionId: id,
      resourceId: rootId,
      sourceUrl: session.sourceUrl,
      requestHeaders: { ...session.headers },
      transport: "electron-main-fetch",
      resourceKind: kind,
      activeSessions: this.sessions.size,
    });
    const route =
      kind === "hls"
        ? "hls"
        : kind === "progressive-vod"
          ? "media"
          : kind === "dash"
            ? "dash"
            : "stream";
    return {
      id,
      url: `http://127.0.0.1:${this.port}/${route}/${id}/${rootId}`,
    };
  }

  releaseSession(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    this.releaseContexts.set(id, session);
    session.cookies.dispose();
    session.loginCookieJar?.removeAllCookiesSync();
    session.portalCredentials = undefined;
    this.diagnostics?.record({
      event: "proxy-session-released",
      operation: "session-release",
      sessionId: id,
      resourceId: session.resources.keys().next().value,
      sourceUrl: session.sourceUrl,
      requestHeaders: { ...session.headers },
      transport: "electron-main-fetch",
      resourceKind: session.kind,
      activeSessions: this.sessions.size,
    });
    const teardown = this.teardownSession(session);
    this.releaseOperations.set(id, teardown);
    void teardown.then(() => {
      if (this.releaseOperations.get(id) === teardown) this.releaseOperations.delete(id);
      if (this.releaseContexts.get(id) === session) {
        this.recordReleaseDiagnostic("proxy-session-release-confirmed", id, session);
        this.releaseContexts.delete(id);
      }
      for (const [attemptId, attempt] of this.autoAttempts) {
        if (attempt.sessionId === id) this.autoAttempts.delete(attemptId);
      }
    }, (error: unknown) => {
      this.recordReleaseDiagnostic("proxy-release-failed", id, session, error);
    });
  }

  async releaseSessionAndWait(id: string, ownerId?: number): Promise<void> {
    if (ownerId !== undefined && (this.sessions.has(id) || this.releaseContexts.has(id))) {
      this.assertSessionOwner(id, ownerId);
    }
    if (this.sessions.has(id)) this.releaseSession(id);
    const teardown = this.releaseOperations.get(id);
    if (!teardown) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      await Promise.race([
        teardown,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => {
              timedOut = true;
              reject(new Error(`Timed out waiting for playback proxy session ${id} to stop.`));
            },
            this.releaseTeardownTimeoutMs,
          );
          timer.unref?.();
        }),
      ]);
    } catch (error) {
      const session = this.releaseContexts.get(id);
      if (timedOut && session) {
        this.recordReleaseDiagnostic("proxy-release-timeout", id, session, error, this.releaseTeardownTimeoutMs);
      }
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private recordReleaseDiagnostic(
    event: string,
    sessionId: string,
    session: ProxySession,
    error?: unknown,
    timeoutMs?: number,
  ): void {
    this.diagnostics?.record({
      event,
      operation: "session-release",
      sessionId,
      resourceId: session.resources.keys().next().value,
      sourceUrl: session.sourceUrl,
      phase: "release",
      transport: "electron-main-fetch",
      resourceKind: session.kind,
      activeSessions: this.sessions.size,
      details: [
        `activeHandlers=${session.activeHandlers.size}`,
        ...(timeoutMs === undefined ? [] : [`timeoutMs=${timeoutMs}`]),
      ].join(";"),
      ...(error === undefined ? {} : { error }),
    });
  }

  private async teardownSession(session: ProxySession): Promise<void> {
    const warm = session.warmedResponse;
    session.warmedResponse = undefined;
    if (warm) clearTimeout(warm.expiresTimer);
    for (const request of session.requests) request.abort();
    let cancelWarm: Promise<void> | undefined;
    try {
      cancelWarm = warm?.response.body?.cancel().catch(() => undefined);
    } catch (error) {
      cancelWarm = Promise.reject(error);
    }
    const results = await Promise.allSettled([
      ...(cancelWarm ? [cancelWarm] : []),
      ...(session.warmedResponseCleanup ? [session.warmedResponseCleanup] : []),
      ...session.activeHandlers,
    ]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    this.shuttingDown = true;
    this.shutdownPromise = this.finishShutdown();
    return this.shutdownPromise;
  }

  private async finishShutdown(): Promise<void> {
    await Promise.allSettled(
      [...this.sessions.keys()].map((id) => this.releaseSessionAndWait(id)),
    );
    clearInterval(this.sweepTimer);
    this.unsubscribeAccountInvalidation();
    const startup = this.serverStartup;
    if (startup) await startup.catch(() => undefined);
    const server = this.server;
    this.server = null;
    this.port = null;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /** Test-only visibility into lifecycle without exposing source URLs. */
  get sessionCount(): number {
    return this.sessions.size;
  }

  private async ensureServer(): Promise<void> {
    if (this.server && this.port !== null) return;
    if (!this.serverStartup) {
      const startup = this.startServer();
      this.serverStartup = startup;
      void startup
        .finally(() => {
          if (this.serverStartup === startup) this.serverStartup = null;
        })
        .catch(() => undefined);
    }
    await this.serverStartup;
  }

  private async startServer(): Promise<void> {
    const server = createServer(
      (request, response) => void this.handleRequest(request, response),
    );
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Unable to start the local HLS proxy.");
    }
    this.server = server;
    this.port = address.port;
  }

  private async handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const origin = request.headers.origin;
    if (!isAllowedRendererOrigin(origin)) {
      response.writeHead(403).end();
      return;
    }
    response.setHeader(
      "Access-Control-Allow-Origin",
      origin === "null" ? "null" : (origin ?? "*"),
    );
    response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
    response.setHeader(
      "Access-Control-Allow-Headers",
      request.headers["access-control-request-headers"] ??
        "Range, Accept, Content-Type, Authorization",
    );
    response.setHeader(
      "Access-Control-Expose-Headers",
      `Accept-Ranges, Content-Length, Content-Range, Content-Type, Retry-After, ${DASH_UPSTREAM_URI_HEADER}, ${DASH_REQUEST_ID_HEADER}, ${DASH_RESOURCE_KIND_HEADER}`,
    );
    response.setHeader("Vary", "Origin");
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    if (
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      request.method !== "POST"
    ) {
      response.writeHead(405).end();
      return;
    }

    const match = request.url?.match(
      /^(\/hls|\/media|\/stream|\/dash)\/([a-f0-9]{48})\/([a-f0-9]{32})(\/continuous)?$/,
    );
    if (!match) {
      response.writeHead(404).end();
      return;
    }
    const [, route, sessionId, resourceId] = match;
    if (match[4] && route !== "/media") {
      response.writeHead(404).end();
      return;
    }
    const session = this.sessions.get(sessionId);
    const resource = session?.resources.get(resourceId);
    const expectedKind =
      route === "/hls"
        ? "hls"
        : route === "/media"
          ? "progressive-vod"
          : route === "/dash"
            ? "dash"
            : "mpegts";
    if (!session || !resource || session.kind !== expectedKind) {
      response.writeHead(404).end();
      return;
    }
    if (
      request.method === "POST" &&
      (session.kind !== "dash" || !resource.isLicense)
    ) {
      response.writeHead(405).end();
      return;
    }
    const warmedResponse = this.takeWarmedResponse(session, resourceId, request);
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
        await this.discardWarmedResponse(session);
      } else if (!warmedResponse && session.warmedResponseCleanup) {
        await session.warmedResponseCleanup;
      }
      const requestedRange =
        session.kind === "progressive-vod"
          ? parseByteRange(request.headers.range)
          : null;
      const continuous = !!match[4] && (!requestedRange || requestedRange.end === null);
      if (session.kind === "mpegts") {
        await this.streams.handleMpegTsStreamRequest(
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
        await this.streams.handleDashResourceRequest(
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
          this.vodCache.serveProgressiveVodCache(
            session,
            resource,
            requestedRange,
            response,
          )
        ) {
          return;
        }
        await this.vodCache.waitForProgressiveVodPrefetch(resource, requestedRange);
        if (
          this.vodCache.serveProgressiveVodCache(
            session,
            resource,
            requestedRange,
            response,
          )
        ) {
          return;
        }
      }
      const upstreamRange =
        session.kind === "progressive-vod" && requestedRange?.end === null
          ? `bytes=${requestedRange.start}-${Math.min(
              (resource.progressiveVodTotal ?? Number.MAX_SAFE_INTEGER) - 1,
              requestedRange.start + PROGRESSIVE_VOD_PREFETCH_BYTES - 1,
            )}`
          : request.headers.range;
      let upstream = warmedResponse?.response ?? await this.upstream.fetchUpstream(
          requestDiagnostics,
          "initial",
          resource.url,
          {
            method: request.method,
            headers: this.upstream.upstreamHeaders(session, resource.url, upstreamRange),
            redirect: "follow",
            signal: controller.signal,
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
          upstream = await this.upstream.fetchUpstream(
            requestDiagnostics,
            "range-retry",
            resource.url,
            {
              method: "GET",
              headers: this.upstream.upstreamHeaders(
                session,
                resource.url,
                `bytes=${requestedRange.start}-${expandedEnd}`,
              ),
              redirect: "follow",
              signal: controller.signal,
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
        upstream = await this.upstream.fetchUpstream(
          requestDiagnostics,
          "range-retry",
          resource.url,
          {
            method: "GET",
            headers: this.upstream.upstreamHeaders(session, resource.url, upstreamRange),
            redirect: "follow",
            signal: controller.signal,
          },
        );
      }
      if (session.kind === "progressive-vod" && request.method === "GET") {
        upstream = this.vodCache.recoverProgressiveUpstream(upstream, requestDiagnostics, session, resource, controller.signal, continuous);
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
          upstream = await this.upstream.fetchUpstream(
            requestDiagnostics,
            refreshUrl === refreshUrls[0]
              ? "manifest-refresh"
              : "manifest-fallback",
            refreshUrl,
            {
              method: request.method,
              headers: this.upstream.upstreamHeaders(
                session,
                refreshUrl,
                request.headers.range,
              ),
              redirect: "follow",
              signal: controller.signal,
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
            const childId = this.addResource(session, target);
            return `http://127.0.0.1:${this.port}/hls/${sessionId}/${childId}`;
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
          vodCache: this.vodCache,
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
          this.vodCache.storeProgressiveVodCache(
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
        return;
      }
      response.writeHead(upstream.status);
      if (request.method === "HEAD" || !upstream.body) {
        response.end();
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const body = Readable.fromWeb(upstream.body as never);
        let settled = false;
        let terminating = false;
        const cleanup = () => {
          body.off("error", fail);
          body.off("close", bodyClose);
          response.off("error", fail);
          response.off("close", responseClose);
          response.off("finish", finish);
        };
        const complete = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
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
        const responseClose = () => {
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
        const bodyClose = () => {
          if (!body.readableEnded && !response.destroyed && !response.writableFinished) {
            fail(new Error("Playback response body closed before reaching EOF."));
          }
        };
        const finish = () => {
          if (!terminating) complete();
        };
        body.once("error", fail);
        body.once("close", bodyClose);
        response.once("error", fail);
        response.once("close", responseClose);
        response.once("finish", finish);
        if (response.destroyed) {
          responseClose();
          return;
        }
        if (response.writableFinished) {
          complete();
          return;
        }
        body.pipe(response);
      });
    } catch (error) {
      if (!requestDiagnostics.upstreamErrorRecorded) {
        this.diagnostics?.record({
          event: "proxy-request-error",
          requestId: requestDiagnostics.requestId,
          sessionId: requestDiagnostics.sessionId,
          resourceId: requestDiagnostics.resourceId,
          sourceUrl: requestDiagnostics.sourceUrl,
          requestUrl: resource.url,
          requestHeaders: this.upstream.upstreamHeaders(session, resource.url, request.headers.range),
          phase: requestDiagnostics.phase,
          transport: "electron-main-fetch",
          resourceKind: requestDiagnostics.resourceKind,
          activeSessions: this.sessions.size,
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

  private takeWarmedResponse(
    session: ProxySession,
    resourceId: string,
    request: IncomingMessage,
  ): NonNullable<ProxySession["warmedResponse"]> | undefined {
    const warmed = session.warmedResponse;
    if (!warmed || warmed.resourceId !== resourceId) return undefined;
    const resource = session.resources.get(resourceId);
    if (resource?.url !== warmed.sourceUrl || request.method !== warmed.method) return undefined;
    const range = request.headers.range?.trim();
    const exactRequest = !range;
    const compatibleInitialRange =
      session.kind === "progressive-vod" &&
      warmed.response.status === 200 &&
      parseByteRange(range)?.start === 0 &&
      parseByteRange(range)?.end === null;
    if (!exactRequest && !compatibleInitialRange) return undefined;
    session.warmedResponse = undefined;
    clearTimeout(warmed.expiresTimer);
    return warmed;
  }

  private async discardWarmedResponse(session: ProxySession): Promise<void> {
    const warmed = session.warmedResponse;
    if (!warmed) {
      await session.warmedResponseCleanup;
      return;
    }
    session.warmedResponse = undefined;
    clearTimeout(warmed.expiresTimer);
    const cleanup = (async () => {
      warmed.controller.abort();
      await warmed.response.body?.cancel().catch(() => undefined);
      session.requests.delete(warmed.controller);
    })();
    session.warmedResponseCleanup = cleanup;
    try {
      await cleanup;
    } finally {
      if (session.warmedResponseCleanup === cleanup) session.warmedResponseCleanup = undefined;
    }
  }


  // Keep issued URLs valid until the session is released, including across
  // playlist refreshes while the player may still request older segments.
  private addResource(session: ProxySession, url: string): string {
    const existingId = session.resourceIds.get(url);
    const existing = existingId && session.resources.get(existingId);
    if (existingId && existing) {
      session.resources.delete(existingId);
      session.resources.set(existingId, existing);
      return existingId;
    }
    const id = opaqueId(16);
    session.resources.set(id, {
      url,
      isManifest: isHlsManifest(null, url),
    });
    session.resourceIds.set(url, id);
    return id;
  }

  private sweepExpiredSessions(): void {
    const oldestAllowed = Date.now() - SESSION_IDLE_MS;
    for (const [id, session] of this.sessions) {
      if (session.requests.size === 0 && session.lastUsedAt < oldestAllowed) {
        this.releaseSession(id);
      }
    }
  }
}

export const hlsPlaybackProxy = new HlsPlaybackProxyService({
  diagnostics: playbackDiagnostics,
});
