import { createServer, type Server } from "node:http";
import type { PlaybackRequestPolicy, PlaybackResourceKind } from "@arm-nator/shared/interfaces";
import { resolveMpegTsRemuxerPath } from "./mpegts-remux-runtime";
import { playbackAccountProfiles } from "./playback-account-profile.service";
import { playbackDiagnostics, type PlaybackDiagnosticsStore } from "./playback-diagnostics.service";
import {
  SESSION_IDLE_MS,
  SESSION_SWEEP_MS,
  DEFAULT_AUTO_STARTUP_TIMEOUT_MS,
  DEFAULT_RELEASE_TEARDOWN_TIMEOUT_MS,
  isHttpUrl,
  opaqueId,
} from "./hls-proxy-helpers";
import type {
  HlsProxySession,
  HlsProxySessionInput,
  ProgressiveVodProxySession,
  MpegTsProxySession,
  DashProxySession,
  AutoPlaybackProxySession,
  ProxySession,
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
import { HlsProxyRequestHandler } from "./hls-proxy-request-handler";
import { HlsProxyAutoPreparer } from "./hls-proxy-auto-preparer";
import {
  buildProxySession,
  localSessionUrl,
  releaseDiagnostic,
  teardownProxySession,
} from "./hls-proxy-session-factory";
import { assertProxyOwner, registerDashLicense, registerDashResource } from "./hls-proxy-dash-registry";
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
  private readonly releaseOperations = new Map<string, Promise<void>>();
  private readonly releaseContexts = new Map<string, ProxySession>();
  private readonly unsubscribeAccountInvalidation: () => void;
  private readonly upstream = new HlsProxyUpstream(this.sessions, () => this.diagnostics);
  private readonly vodCache = new HlsProxyVodCache(this.sessions, this.upstream);
  private readonly streams = new HlsProxyStreamHandlers(this.upstream, () => this.mpegTsRemuxerPath);
  private readonly requestHandler = new HlsProxyRequestHandler({
    sessions: this.sessions,
    upstream: this.upstream,
    vodCache: this.vodCache,
    streams: this.streams,
    getDiagnostics: () => this.diagnostics,
    getPort: () => this.port,
  });
  private readonly autoPreparer = new HlsProxyAutoPreparer({
    sessions: this.sessions,
    upstream: this.upstream,
    getDiagnostics: () => this.diagnostics,
    getStartupHeaderTimeoutMs: () => this.startupHeaderTimeoutMs,
    getStartupPrefixTimeoutMs: () => this.startupPrefixTimeoutMs,
    getRemuxerPath: () => this.mpegTsRemuxerPath,
    createProxySession: (kind, input) => this.createProxySession(kind, input),
    releaseSessionAndWait: (id, ownerId) => this.releaseSessionAndWait(id, ownerId),
    isSessionCleanupPending: (id) => this.sessions.has(id) || this.releaseOperations.has(id),
  });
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
    return registerDashResource(session, targetUrl, resourceKind, (id) => this.localDashUrl(sessionId, id));
  }

  registerDashLicense(
    sessionId: string,
    licenseUrl: string,
    licenseHeaders?: Record<string, string>,
    ownerId?: number,
  ): string {
    const session = this.requireDashSession(sessionId, ownerId);
    return registerDashLicense(session, licenseUrl, licenseHeaders, (id) => this.localDashUrl(sessionId, id));
  }

  assertSessionOwner(sessionId: string, ownerId: number): void {
    const session = this.sessions.get(sessionId) ?? this.releaseContexts.get(sessionId);
    if (!session) {
      throw new Error("Playback proxy session does not exist.");
    }
    assertProxyOwner(session.ownerId, ownerId, `playback proxy session ${sessionId}`);
  }

  assertAttemptOwner(attemptId: string, ownerId: number): void {
    this.autoPreparer.assertAttemptOwner(attemptId, ownerId);
  }

  private requireDashSession(sessionId: string, ownerId?: number): ProxySession {
    const session = this.sessions.get(sessionId);
    if (!session || session.kind !== "dash") {
      throw new Error("DASH proxy session does not exist.");
    }
    if (ownerId !== undefined) {
      assertProxyOwner(session.ownerId, ownerId, `DASH proxy session ${sessionId}`);
    }
    return session;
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
    return this.autoPreparer.createAutoSession(url, headers, isLive, attemptId, requestPolicy, ownerId);
  }

  cancelAutoSession(attemptId: string, ownerId?: number): Promise<void> {
    return this.autoPreparer.cancelAutoSession(attemptId, ownerId);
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
    const { session, rootId } = buildProxySession(kind, input);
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
    return { id, url: localSessionUrl(this.port, kind, id, rootId) };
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
    const teardown = teardownProxySession(session);
    this.releaseOperations.set(id, teardown);
    void teardown.then(() => {
      if (this.releaseOperations.get(id) === teardown) this.releaseOperations.delete(id);
      if (this.releaseContexts.get(id) === session) {
        this.recordReleaseDiagnostic("proxy-session-release-confirmed", id, session);
        this.releaseContexts.delete(id);
      }
      this.autoPreparer.forgetSession(id);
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
    this.diagnostics?.record(
      releaseDiagnostic(event, sessionId, session, this.sessions.size, error, timeoutMs),
    );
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
      (request, response) => void this.requestHandler.handleRequest(request, response),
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
