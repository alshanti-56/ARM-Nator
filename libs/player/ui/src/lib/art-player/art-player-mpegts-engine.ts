import mpegts from "mpegts.js";
import { createDevLogger } from "@arm-nator/shared/interfaces";
import {
  type PlaybackDiagnostic,
  classifyMpegTsPlaybackIssue,
} from "../playback-diagnostics/playback-diagnostics.util";
import type { WebVideoPlaybackIntent } from "../player-controls";
import {
  MpegTsLiveRecovery,
  createMpegTsConfig,
  isRecoverableMpegTsLiveFailure,
} from "../web-video-support/mpegts-live-recovery";
import { LivePlaybackWatchdog } from "../web-video-support/live-playback-watchdog";
import { MpegTsProxySession } from "../web-video-support/mpegts-proxy-session";
import {
  type ArtPlayerEngineHost,
  createArtPlayerSourceMetadata,
  getBufferAheadSeconds,
} from "./art-player-source-config";

const debugMpegTs = createDevLogger("ArtPlayer MPEG-TS");
const MPEGTS_STARTUP_GRACE_MS = 20_000;
/** How long ArtPlayer repairs a dropped live MPEG-TS connection before reporting it. */
const LIVE_SELF_REPAIR_BUDGET_MS = 30_000;

/**
 * Plays raw MPEG-TS streams through mpegts.js. A dropped live connection is
 * reopened quietly; its issue is reported only when the repair gives up, and
 * then only after the media already buffered has run out.
 */
export class ArtPlayerMpegTsEngine {
  private readonly proxy = new MpegTsProxySession();
  private readonly watchdog = new LivePlaybackWatchdog();
  private readonly recovery: MpegTsLiveRecovery;
  private player: mpegts.Player | null = null;
  private url = "";
  private video: HTMLVideoElement | null = null;
  private lastIssue: PlaybackDiagnostic | null = null;
  private pendingIssue: PlaybackDiagnostic | null = null;
  private issueTimer: ReturnType<typeof setTimeout> | undefined;
  private errorListener: ((type: string, details: string, info: unknown) => void) | null = null;
  private endedListener: EventListener | null = null;
  private playingListener: EventListener | null = null;
  private nativeErrorListener: EventListener | null = null;

  constructor(private readonly host: ArtPlayerEngineHost) {
    this.recovery = new MpegTsLiveRecovery({
      isLive: host.config.isLive,
      restart: () => this.restartAfterDisconnect(),
      getRecoveryBudgetMs: () => LIVE_SELF_REPAIR_BUDGET_MS,
      onExhausted: ({ reason }) => this.handleRecoveryExhausted(reason),
      onScheduled: ({ attempt, delayMs, reason }) =>
        debugMpegTs(`Reconnect ${attempt} in ${delayMs}ms:`, reason),
    });
  }

  /** Opens the local MPEG-TS relay for a new source, then starts playback. */
  start(video: HTMLVideoElement, url: string): void {
    if (!mpegts.isSupported()) {
      return;
    }
    const { config } = this.host;
    this.url = url;
    this.video = video;
    const sourceGeneration = this.host.sourceGeneration();
    const isCurrent = () =>
      !this.host.isDestroyed() &&
      sourceGeneration === this.host.sourceGeneration() &&
      this.url === url &&
      this.video === video;
    void this.proxy
      .load(
        url,
        config.mpegTsRequestHeaders,
        isCurrent,
        config.isLive(),
        config.preparedProxy,
        config.requestPolicy,
        config.direct,
      )
      .then((playbackUrl) => {
        if (!isCurrent()) {
          return;
        }
        this.open(video, playbackUrl, url);
      })
      .catch((error: unknown) => {
        if (!isCurrent()) {
          return;
        }
        config.emitPlaybackIssue(
          classifyMpegTsPlaybackIssue(
            {
              type: "network",
              details: "MPEG-TS proxy initialization failed.",
              info: error,
            },
            createArtPlayerSourceMetadata(url, "video/mp2t"),
          ),
        );
      });
  }

  notifyPlaybackIntent(intent: WebVideoPlaybackIntent): void {
    this.watchdog.notifyPlaybackIntent(intent);
  }

  resetRecovery(): void {
    this.recovery.reset();
  }

  /** Stops the engine; with preserveRecovery the source and relay are kept for a reconnect. */
  destroy(preserveRecovery = false): void {
    this.watchdog.stop();
    this.clearIssue();
    const engine = this.player;
    const video = this.video;
    if (video && this.endedListener) {
      video.removeEventListener("ended", this.endedListener);
    }
    if (video && this.playingListener) {
      video.removeEventListener("playing", this.playingListener);
    }
    if (video && this.nativeErrorListener) {
      video.removeEventListener("error", this.nativeErrorListener);
    }
    this.endedListener = null;
    this.playingListener = null;
    this.nativeErrorListener = null;

    if (engine && this.errorListener) {
      engine.off(mpegts.Events.ERROR, this.errorListener);
    }
    this.errorListener = null;
    if (engine) {
      engine.pause();
      engine.unload();
      engine.detachMediaElement();
      engine.destroy();
    }
    this.player = null;
    if (!preserveRecovery) {
      this.proxy.release();
      this.recovery.reset();
      this.url = "";
      this.video = null;
    }
  }

  /** Final teardown of the recovery timers when the session is destroyed. */
  dispose(): void {
    this.recovery.destroy();
    this.watchdog.destroy();
  }

  releaseProxy(): void {
    this.proxy.release();
  }

  releaseProxyAndWait(): Promise<void> {
    return this.proxy.releaseAndWait();
  }

  restartAfterDisconnect(): void {
    const video = this.video;
    const url = this.url;
    if (this.host.isDestroyed() || !video || !url || !this.host.config.isLive()) {
      return;
    }
    this.destroy(true);
    this.open(video, this.proxy.currentUrl ?? url, url);
  }

  private open(video: HTMLVideoElement, url: string, sourceUrl = url): void {
    const { config } = this.host;
    const isLive = config.isLive();
    const directHeaders =
      this.proxy.currentUrl === url ? undefined : config.mpegTsRequestHeaders;
    const engine = mpegts.createPlayer(
      {
        type: "mpegts",
        isLive,
        url,
      },
      {
        ...createMpegTsConfig(isLive),
        ...(directHeaders ? { headers: directHeaders } : {}),
      },
    );
    this.player = engine;
    this.errorListener = (type, details, info) => {
      if (this.host.isDestroyed() || this.player !== engine) {
        return;
      }
      debugMpegTs("Engine error:", { type, details });
      if (isLive && isRecoverableMpegTsLiveFailure(type, details, info)) {
        // Repair quietly; the issue is reported only if the repair gives up.
        this.lastIssue = classifyMpegTsPlaybackIssue(
          { type, details, info },
          createArtPlayerSourceMetadata(sourceUrl, "video/mp2t"),
        );
        this.requestSelfRepair(`${type}: ${details}`);
      } else {
        config.emitPlaybackIssue(
          classifyMpegTsPlaybackIssue(
            { type, details, info },
            createArtPlayerSourceMetadata(sourceUrl, "video/mp2t"),
          ),
        );
      }
    };
    this.endedListener = () => {
      if (isLive) {
        this.requestSelfRepair("Live MPEG-TS connection reached EOF.");
      }
    };
    this.playingListener = () => {
      this.recovery.markPlaying();
      this.lastIssue = null;
      this.host.setSelfRepairing(false);
      this.clearIssue();
    };
    this.nativeErrorListener = () => {
      debugMpegTs(
        `Native media error: ${JSON.stringify({
          code: video.error?.code,
          message: video.error?.message,
          networkState: video.networkState,
          readyState: video.readyState,
        })}`,
      );
    };

    engine.attachMediaElement(video);
    this.host.bindControlsSource({ kind: "mpegts" });
    engine.on(mpegts.Events.ERROR, this.errorListener);
    video.addEventListener("ended", this.endedListener);
    video.addEventListener("playing", this.playingListener);
    video.addEventListener("error", this.nativeErrorListener);
    if (isLive) {
      this.watchdog.start(video, {
        isLive: config.isLive,
        startupGraceMs: MPEGTS_STARTUP_GRACE_MS,
        onNoProgress: (reason) => this.requestSelfRepair(reason),
        onUnstable: () => this.recovery.markUnstable(),
        onUserPause: () => {
          this.recovery.reset();
          this.host.setSelfRepairing(false);
        },
      });
    }
    engine.load();
    const playResult = this.host.playbackIntent() === "pause" ? undefined : engine.play();
    if (playResult) {
      void playResult.catch((error: unknown) => {
        debugMpegTs(
          `Initial play() rejected: ${JSON.stringify({
            name: error instanceof Error ? error.name : undefined,
            message: error instanceof Error ? error.message : String(error),
            mediaErrorCode: video.error?.code,
            mediaErrorMessage: video.error?.message,
            networkState: video.networkState,
            readyState: video.readyState,
          })}`,
        );
      });
    }
  }

  private requestSelfRepair(reason: string): void {
    this.recovery.request(reason);
    this.host.setSelfRepairing(true);
  }

  private handleRecoveryExhausted(reason: string): void {
    this.host.setSelfRepairing(false);
    const issue =
      this.pendingIssue ??
      this.lastIssue ??
      classifyMpegTsPlaybackIssue(
        { type: "network", details: reason, info: undefined },
        createArtPlayerSourceMetadata(this.url, "video/mp2t"),
      );
    const video = this.video;
    if (video && getBufferAheadSeconds(video) > 0.5) {
      this.deferIssue(issue);
      return;
    }
    this.clearIssue();
    this.host.config.emitPlaybackIssue(issue);
  }

  private deferIssue(issue: PlaybackDiagnostic): void {
    this.clearIssue();
    this.pendingIssue = issue;
    const check = () => {
      this.issueTimer = undefined;
      if (this.pendingIssue !== issue) {
        return;
      }
      const video = this.video;
      if (
        video &&
        !video.ended &&
        !video.error &&
        getBufferAheadSeconds(video) > 0.5
      ) {
        this.issueTimer = setTimeout(check, 500);
        return;
      }
      this.pendingIssue = null;
      this.host.config.emitPlaybackIssue(issue);
    };
    this.issueTimer = setTimeout(check, 500);
  }

  private clearIssue(): void {
    if (this.issueTimer !== undefined) {
      clearTimeout(this.issueTimer);
      this.issueTimer = undefined;
    }
    this.pendingIssue = null;
  }
}
