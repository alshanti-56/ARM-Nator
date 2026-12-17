import { ipcMain } from "electron";
import {
  CLOSE_EXTERNAL_PLAYER_SESSION,
  ExternalPlayerControlAction,
  PlaybackNetworkInspection,
  PlayerContentInfo,
  PlaybackRequestPolicy,
  PlaybackResourceKind,
    PROVIDER_REQUEST_TIMEOUTS
} from "@arm-nator/shared/interfaces";
import {
  MPV_PLAYER_PATH,
  store,
  VLC_PLAYER_PATH,
} from "../services/store.service";
import { normalizePlayerPathForStore } from "./external-player-launch-context";
import { assertMainWindowSender } from "./trusted-sender";
import {
  externalPlayerSessions,
  traceExternalPlayer,
} from "./external-player-runtime";
import {
  controlMpvSession,
  getMpvAvailability,
  openMpvPlayer,
  setMpvReuseInstance,
} from "./mpv-session.service";
import {
  controlVlcSession,
  getVlcAvailability,
  openVlcPlayer,
  setVlcReuseInstance,
} from "./vlc-session.service";
import { hlsPlaybackProxy } from "../services/hls-playback-proxy.service";

import { createAutomaticPlaybackApi } from "../services/automatic-playback-api";
import { playbackDiagnostics } from "../services/playback-diagnostics.service";
import { playbackAccountProfiles } from "../services/playback-account-profile.service";

const automaticPlayback = createAutomaticPlaybackApi(hlsPlaybackProxy, playbackDiagnostics);
ipcMain.handle("PREPARE_AUTO_PLAYBACK", (event, url: string, headers: Record<string, string> | undefined, isLive: boolean, attemptId: string, policy?: PlaybackRequestPolicy) => automaticPlayback.prepare(url, headers, isLive, attemptId, policy, event.sender.id));
ipcMain.handle("CANCEL_AUTO_PLAYBACK_PREPARATION", (event, attemptId: string) => automaticPlayback.cancel(attemptId, event.sender.id));
ipcMain.handle("RELEASE_AUTO_PLAYBACK_SESSION", (event, sessionId: string) => automaticPlayback.release(sessionId, event.sender.id));
ipcMain.handle("RECORD_AUTOMATIC_PLAYBACK_DECISION", (_event, decision: Parameters<typeof automaticPlayback.recordDecision>[0]) => automaticPlayback.recordDecision(decision));

export {
  buildExternalPlayerSpawnSpec,
  buildPlayerArgsWithCustomArguments,
  parseExternalPlayerArguments,
  resolveExternalPlayerLaunchContext,
  shouldReuseMpvInstance,
  shouldReuseVlcInstance,
  shouldUseMpvSocketBridge,
} from "./external-player-launch-context";
export {
  buildVlcEnqueueCommands,
  parseVlcRcNumericResponse,
  parseVlcRcPlaybackState,
} from "./vlc-session.service";

export default class PlayerEvents {
  static bootstrapPlayerEvents(): Electron.IpcMain {
    return ipcMain;
  }
}

const PLAYBACK_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

ipcMain.handle(
  "INSPECT_PLAYBACK_URL",
  async (
    _event,
    requestedUrl: string,
    requestHeaders: Record<string, string> = {},
  ): Promise<PlaybackNetworkInspection> => {
    const startedAt = performance.now();
    const redirectChain: PlaybackNetworkInspection["redirectChain"] = [];
    let currentUrl = requestedUrl;

    try {
      for (let redirectCount = 0; redirectCount <= 10; redirectCount++) {
        const response = await fetch(currentUrl, {
          method: "GET",
          headers: {
            Range: "bytes=0-65535",
            ...requestHeaders,
          },
          redirect: "manual",
          signal: AbortSignal.timeout(PROVIDER_REQUEST_TIMEOUTS.streamProbeMs),
        });
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          headers[key] = value;
        });
        const location = response.headers.get("location") ?? undefined;
        redirectChain.push({
          url: currentUrl,
          status: response.status,
          location,
        });

        if (PLAYBACK_REDIRECT_STATUSES.has(response.status) && location) {
          await response.body?.cancel();
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }

        const contentType = response.headers.get("content-type") ?? undefined;
        const contentLengthValue = response.headers.get("content-length");
        const contentLength = contentLengthValue
          ? Number(contentLengthValue)
          : undefined;
        const lowerUrl = currentUrl.toLowerCase().split("?")[0];
        const isHlsManifest =
          contentType?.includes("mpegurl") || lowerUrl.endsWith(".m3u8");
        let detectedLive: boolean | undefined;
        if (isHlsManifest) {
          const manifest = await response.text();
          detectedLive = !manifest.includes("#EXT-X-ENDLIST");
        } else {
          detectedLive =
            contentType?.startsWith("video/") &&
            Number.isFinite(contentLength) &&
            (contentLength ?? 0) > 0
              ? false
              : undefined;
          await response.body?.cancel();
        }
        return {
          requestedUrl,
          finalUrl: response.url || currentUrl,
          status: response.status,
          statusText: response.statusText,
          contentType,
          contentLength:
            Number.isFinite(contentLength) && contentLength! >= 0
              ? contentLength
              : undefined,
          headers,
          redirectChain,
          detectedLive,
          elapsedMs: performance.now() - startedAt,
        };
      }
      throw new Error("Too many redirects.");
    } catch (error) {
      return {
        requestedUrl,
        finalUrl: currentUrl,
        status: 0,
        statusText: "Network error",
        headers: {},
        redirectChain,
        elapsedMs: performance.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },
);

ipcMain.handle("GET_PLAYER_ENGINE_AVAILABILITY", async () => [
  getMpvAvailability(),
  getVlcAvailability(),
]);

ipcMain.handle(
  "CREATE_HLS_PROXY_SESSION",
  async (event, url: string, headers?: Record<string, string>, requestPolicy?: PlaybackRequestPolicy) =>
    hlsPlaybackProxy.createSession({ url, headers, requestPolicy, ownerId: event.sender.id }),
);

ipcMain.handle(
  "CREATE_PROGRESSIVE_VOD_PROXY_SESSION",
  async (event, url: string, headers?: Record<string, string>, requestPolicy?: PlaybackRequestPolicy) =>
    hlsPlaybackProxy.createProgressiveVodSession({ url, headers, requestPolicy, ownerId: event.sender.id }),
);

ipcMain.handle(
  "CREATE_MPEGTS_PROXY_SESSION",
  async (event, url: string, headers?: Record<string, string>, isLive?: boolean, requestPolicy?: PlaybackRequestPolicy) =>
    hlsPlaybackProxy.createMpegTsSession({ url, headers, isLive, requestPolicy, ownerId: event.sender.id }),
);

ipcMain.handle(
  "CREATE_DASH_PROXY_SESSION",
  async (event, url: string, headers?: Record<string, string>, requestPolicy?: PlaybackRequestPolicy) =>
    hlsPlaybackProxy.createDashSession({ url, headers, requestPolicy, ownerId: event.sender.id }),
);

ipcMain.handle(
  "REGISTER_DASH_PROXY_RESOURCE",
  (event, sessionId: string, targetUrl: string, resourceKind?: PlaybackResourceKind) =>
    hlsPlaybackProxy.registerDashResource(
      sessionId,
      targetUrl,
      resourceKind,
      event.sender.id,
    ),
);

ipcMain.handle(
  "REGISTER_DASH_PROXY_LICENSE",
  (event, sessionId: string, licenseUrl: string, licenseHeaders?: Record<string, string>) =>
    hlsPlaybackProxy.registerDashLicense(sessionId, licenseUrl, licenseHeaders, event.sender.id),
);

ipcMain.handle("RELEASE_DASH_PROXY_SESSION", (event, sessionId: string) =>
  hlsPlaybackProxy.releaseSessionAndWait(sessionId, event.sender.id),
);

ipcMain.handle("GET_PLAYBACK_RECOVERY_AVAILABILITY", (event, accountRef: string) => {
  void event;
  return playbackAccountProfiles.getAvailability(accountRef);
});

ipcMain.handle("CLEAR_PLAYBACK_ACCOUNT_PROFILE", (event, accountRef: string) => {
  void event;
  playbackAccountProfiles.clear(accountRef);
});

ipcMain.handle("RELEASE_HLS_PROXY_SESSION", (event, sessionId: string) => {
  return hlsPlaybackProxy.releaseSessionAndWait(sessionId, event.sender.id);
});

ipcMain.handle(
  "RELEASE_PROGRESSIVE_VOD_PROXY_SESSION",
  (event, sessionId: string) => {
    return hlsPlaybackProxy.releaseSessionAndWait(sessionId, event.sender.id);
  },
);

ipcMain.handle("RELEASE_MPEGTS_PROXY_SESSION", (event, sessionId: string) => {
  return hlsPlaybackProxy.releaseSessionAndWait(sessionId, event.sender.id);
});

ipcMain.handle(
  "OPEN_MPV_PLAYER",
  async (
    event,
    url: string,
    title: string,
    thumbnail?: string,
    userAgent?: string,
    referer?: string,
    origin?: string,
    contentInfo?: PlayerContentInfo,
    startTime?: number,
    headers?: Record<string, string>,
    subtitleUrl?: string,
  ) => {
    assertMainWindowSender(event, "OPEN_MPV_PLAYER");
    return openMpvPlayer({
      url,
      title,
      thumbnail,
      userAgent,
      referer,
      origin,
      contentInfo,
      startTime,
      headers,
      subtitleUrl,
    });
  },
);

ipcMain.handle(
  "SET_MPV_PLAYER_PATH",
  (event, mpvPlayerPath: string | null | undefined) => {
    assertMainWindowSender(event, "SET_MPV_PLAYER_PATH");
    const normalizedPlayerPath = normalizePlayerPathForStore(mpvPlayerPath);
    traceExternalPlayer("set mpv player path", {
      playerPath: normalizedPlayerPath,
    });
    store.set(MPV_PLAYER_PATH, normalizedPlayerPath);
  },
);

ipcMain.handle("SET_MPV_REUSE_INSTANCE", (_event, reuseInstance: boolean) => {
  setMpvReuseInstance(reuseInstance);
});

ipcMain.handle(
  "OPEN_VLC_PLAYER",
  async (
    event,
    url: string,
    title: string,
    thumbnail?: string,
    userAgent?: string,
    referer?: string,
    origin?: string,
    contentInfo?: PlayerContentInfo,
    startTime?: number,
    headers?: Record<string, string>,
    subtitleUrl?: string,
  ) => {
    assertMainWindowSender(event, "OPEN_VLC_PLAYER");
    return openVlcPlayer({
      url,
      title,
      thumbnail,
      userAgent,
      referer,
      origin,
      contentInfo,
      startTime,
      headers,
      subtitleUrl,
    });
  },
);

ipcMain.handle(
  "SET_VLC_PLAYER_PATH",
  (event, vlcPlayerPath: string | null | undefined) => {
    assertMainWindowSender(event, "SET_VLC_PLAYER_PATH");
    const normalizedPlayerPath = normalizePlayerPathForStore(vlcPlayerPath);
    traceExternalPlayer("set vlc player path", {
      playerPath: normalizedPlayerPath,
    });
    store.set(VLC_PLAYER_PATH, normalizedPlayerPath);
  },
);

ipcMain.handle("SET_VLC_REUSE_INSTANCE", (_event, reuseInstance: boolean) => {
  setVlcReuseInstance(reuseInstance);
});

ipcMain.handle(
  CLOSE_EXTERNAL_PLAYER_SESSION,
  async (_event, sessionId: string) => {
    return externalPlayerSessions.closeSession(sessionId);
  },
);

ipcMain.handle(
  "CONTROL_EXTERNAL_PLAYER_SESSION",
  async (
    _event,
    sessionId: string,
    action: ExternalPlayerControlAction,
    value?: number,
  ) => {
    if (action === "stop") {
      return externalPlayerSessions.closeSession(sessionId);
    }
    const session = externalPlayerSessions.getSession(sessionId);
    return session?.player === "mpv"
      ? controlMpvSession(sessionId, action, value)
      : controlVlcSession(sessionId, action, value);
  },
);
