import Hls, {
  ErrorTypes,
  type ErrorData,
  type LevelLoadedData,
  type ManifestParsedData,
} from "hls.js";
import { createDevLogger } from "@arm-nator/shared/interfaces";
import { classifyHlsPlaybackIssue } from "../playback-diagnostics/playback-diagnostics.util";
import type { WebVideoPlaybackIntent } from "../player-controls";
import { LivePlaybackRecovery } from "../web-video-support/live-playback-recovery";
import { LivePlaybackWatchdog } from "../web-video-support/live-playback-watchdog";
import { VodPlaybackRecovery } from "../web-video-support/vod-playback-recovery";
import { ArtPlayerHlsProxySession } from "./art-player-hls-proxy-session";
import { HlsIssueReporter } from "./art-player-hls-issues";
import { HlsLiveTiming, createHlsConfig } from "./art-player-hls-timing";
import { startNativeHls } from "./art-player-hls-native";
import { handleFatalHlsError } from "./art-player-hls-errors";
import {
  type ArtPlayerEngineHost,
  createArtPlayerSourceMetadata,
  getBufferAheadSeconds,
  unsupportedManifestCodecIssue,
} from "./art-player-source-config";

const debugSource = createDevLogger("ArtPlayer source teardown");

export interface HlsEngineHost extends ArtPlayerEngineHost {
  /** Clears the other engines before this one starts a new source. */
  prepareForSourceChange(preserveHlsRecovery: boolean): void;
}

/**
 * Plays HLS through hls.js (or the browser's own HLS support) behind the
 * local relay. Live network drops are repaired quietly while buffered media
 * keeps playing; movies retry their failed requests.
 */
export class ArtPlayerHlsEngine {
  private readonly proxySession = new ArtPlayerHlsProxySession();
  private readonly watchdog = new LivePlaybackWatchdog();
  private readonly recovery: LivePlaybackRecovery;
  private readonly vodRecovery: VodPlaybackRecovery;
  private readonly timing = new HlsLiveTiming();
  private readonly issues: HlsIssueReporter;
  private hls: Hls | null = null;
  private url = "";
  private video: HTMLVideoElement | null = null;
  private resumeTimer: ReturnType<typeof setTimeout> | undefined;
  private vodPlayingListener: EventListener | null = null;
  private manifestListener: ((event: unknown, data: ManifestParsedData) => void) | null = null;
  private errorListener: ((event: unknown, data: ErrorData) => void) | null = null;
  private levelLoadedListener: ((event: unknown, data: LevelLoadedData) => void) | null = null;

  constructor(private readonly host: HlsEngineHost) {
    const { config } = host;
    this.recovery = new LivePlaybackRecovery({
      isLive: config.isLive,
      restart: () => this.restart(),
      getRecoveryBudgetMs: () => this.timing.recoveryBudgetMs(),
      onExhausted: ({ reason }) => this.handleRecoveryExhausted(reason),
    });
    this.vodRecovery = new VodPlaybackRecovery({
      retry: (kind) => {
        const hls = this.hls;
        if (!hls || config.isLive()) {
          return;
        }
        if (kind === "media") {
          hls.recoverMediaError();
        } else {
          hls.startLoad();
        }
      },
      onExhausted: () => this.issues.reportVodRecoveryExhausted(),
    });
    this.issues = new HlsIssueReporter({
      isDestroyed: () => host.isDestroyed(),
      currentHls: () => this.hls,
      currentVideo: () => this.video,
      currentUrl: () => this.url,
      minimumBufferSeconds: () => this.timing.minimumBufferSeconds(),
      issueGraceMs: () => this.timing.issueGraceMs(),
      emit: (issue) => config.emitPlaybackIssue(issue),
    });
  }

  get currentVideo(): HTMLVideoElement | null {
    return this.video;
  }

  get liveSyncPosition(): number | null | undefined {
    return this.hls?.liveSyncPosition;
  }

  /** A live media error is ignored while enough buffered media keeps playing. */
  shouldDeferNativePlaybackError(errorCode?: number): boolean {
    const video = this.video;
    if (
      !this.host.config.isLive() ||
      !this.hls ||
      !video ||
      video.paused ||
      (errorCode !== 1 && errorCode !== 2)
    ) {
      return false;
    }
    return getBufferAheadSeconds(video) >= this.timing.minimumBufferSeconds();
  }

  start(
    video: HTMLVideoElement,
    url: string,
    preserveRecovery = false,
    resumePlayback = false,
  ): void {
    if (this.host.isDestroyed()) {
      return;
    }

    this.host.prepareForSourceChange(preserveRecovery);
    this.timing.reset();
    if (Hls.isSupported()) {
      this.startHlsJs(video, url, resumePlayback);
      return;
    }
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      startNativeHls({
        host: this.host,
        proxySession: this.proxySession,
        video,
        url,
        resumePlayback,
        onProxyFailure: () => this.emitProxyFailure(url),
      });
    }
  }

  notifyPlaybackIntent(intent: WebVideoPlaybackIntent): void {
    this.watchdog.notifyPlaybackIntent(intent);
  }

  /** The viewer paused: drop pending reports and any queued reconnect. */
  handlePause(): void {
    this.issues.clear();
    this.clearResumeTimer();
    // The watchdog may not be active while a new HLS source is loading.
    // Reset directly as well so a queued reconnect cannot survive that gap.
    this.recovery.reset();
    this.vodRecovery.reset();
  }

  destroy(resetRecovery = true): void {
    this.watchdog.stop();
    this.issues.clear();
    this.clearResumeTimer();
    this.vodRecovery.reset();
    const hls = this.hls;
    if (hls) {
      if (this.manifestListener) {
        hls.off(Hls.Events.MANIFEST_PARSED, this.manifestListener);
      }
      if (this.errorListener) {
        hls.off(Hls.Events.ERROR, this.errorListener);
      }
      if (this.levelLoadedListener) {
        hls.off(Hls.Events.LEVEL_LOADED, this.levelLoadedListener);
      }
      hls.destroy();
    }
    if (this.video && this.vodPlayingListener) {
      this.video.removeEventListener("playing", this.vodPlayingListener);
    }
    this.vodPlayingListener = null;
    this.hls = null;
    this.manifestListener = null;
    this.errorListener = null;
    this.levelLoadedListener = null;
    this.proxySession.release();
    if (resetRecovery) {
      this.url = "";
      this.video = null;
      this.issues.lastNetworkIssue = null;
      this.recovery.reset();
    }
  }

  /** Final teardown of watchdog and recovery when the session is destroyed. */
  dispose(): void {
    this.watchdog.destroy();
    this.recovery.destroy();
  }

  disposeVodRecovery(): void {
    this.vodRecovery.destroy();
  }

  releaseProxyAndWait(): Promise<void> {
    return this.proxySession.releaseAndWait();
  }

  private startHlsJs(video: HTMLVideoElement, url: string, resumePlayback: boolean): void {
    const { config } = this.host;
    const hls = new Hls(createHlsConfig(config.isLive()));
    this.hls = hls;
    this.url = url;
    this.video = video;
    const isCurrent = () => !this.host.isDestroyed() && this.hls === hls;
    if (!config.isLive()) {
      this.vodPlayingListener = () => {
        if (this.video !== video) {
          return;
        }
        this.vodRecovery.markProgress();
        this.issues.clear();
      };
      video.addEventListener("playing", this.vodPlayingListener);
    }
    this.manifestListener = (_event, data) => {
      if (!isCurrent()) {
        return;
      }
      const issue = unsupportedManifestCodecIssue(url, data);
      if (issue) {
        config.emitPlaybackIssue(issue);
      }
    };
    this.errorListener = (_event, data) => {
      if (isCurrent()) this.handleError(hls, url, data);
    };
    this.levelLoadedListener = (_event, data) => {
      if (isCurrent()) this.timing.adapt(hls, data);
    };
    hls.on(Hls.Events.MANIFEST_PARSED, this.manifestListener);
    hls.on(Hls.Events.ERROR, this.errorListener);
    hls.on(Hls.Events.LEVEL_LOADED, this.levelLoadedListener);
    hls.attachMedia(video);
    this.host.bindControlsSource({ kind: "hls", hls });
    void this.proxySession
      .load(
        hls,
        url,
        config.hlsRequestHeaders,
        isCurrent,
        config.preparedProxy,
        config.requestPolicy,
        config.direct,
      )
      .then((loaded) => {
        if (!isCurrent()) {
          return;
        }
        if (!loaded) {
          this.host.clearControlsSource();
          this.destroy();
          this.emitProxyFailure(url);
          return;
        }
        if (config.isLive()) {
          this.watchdog.start(video, {
            isLive: config.isLive,
            onNoProgress: (reason) => this.requestSelfRepair(reason),
            onPlaying: () => {
              this.host.setSelfRepairing(false);
              this.issues.clear();
              this.clearResumeTimer();
              this.issues.lastNetworkIssue = null;
              this.recovery.markPlaying();
            },
            onUnstable: () => this.recovery.markUnstable(),
            onUserPause: () => {
              this.recovery.reset();
              this.host.setSelfRepairing(false);
            },
          });
        }
        if (resumePlayback && this.host.playbackIntent() !== "pause") {
          const playResult = video.play();
          if (playResult) {
            void playResult.catch(() => undefined);
          }
        }
      })
      .catch((error: unknown) => {
        debugSource("Unable to load the HLS proxy:", error);
        if (isCurrent()) {
          this.host.clearControlsSource();
          this.destroy();
          this.emitProxyFailure(url);
        }
      });
  }

  private emitProxyFailure(url: string): void {
    this.host.config.emitPlaybackIssue(
      classifyHlsPlaybackIssue(
        {
          type: ErrorTypes.NETWORK_ERROR,
          details: "Electron HLS proxy initialization failed.",
          fatal: true,
        },
        createArtPlayerSourceMetadata(url, "application/x-mpegURL"),
      ),
    );
  }

  private restart(): void {
    const video = this.video;
    const url = this.url;
    if (this.host.isDestroyed() || !video || !url || !this.host.config.isLive()) {
      return;
    }
    if (getBufferAheadSeconds(video) > this.timing.minimumBufferSeconds()) {
      // A stalled manifest does not mean that the already-buffered MSE media
      // is unusable. Keep the current engine and ask it to load again;
      // replacing HLS here would throw away the visible buffer.
      this.hls?.startLoad();
      this.resumeWhenBuffered(video, url);
      return;
    }
    this.start(video, url, true, true);
  }

  private resumeWhenBuffered(video: HTMLVideoElement, url: string): void {
    this.clearResumeTimer();
    const checkBuffer = () => {
      this.resumeTimer = undefined;
      if (
        this.host.isDestroyed() ||
        this.video !== video ||
        this.url !== url ||
        !this.host.config.isLive()
      ) {
        return;
      }
      if (getBufferAheadSeconds(video) > this.timing.minimumBufferSeconds()) {
        this.resumeTimer = setTimeout(checkBuffer, this.timing.refreshDelayMs());
        return;
      }
      this.start(video, url, true, true);
    };
    this.resumeTimer = setTimeout(checkBuffer, this.timing.refreshDelayMs());
  }

  private clearResumeTimer(): void {
    if (this.resumeTimer !== undefined) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = undefined;
    }
  }

  private requestSelfRepair(reason: string, cancelOnPlaying?: boolean): void {
    this.recovery.request(
      reason,
      cancelOnPlaying === undefined ? undefined : { cancelOnPlaying },
    );
    this.host.setSelfRepairing(true);
  }

  private handleError(hls: Hls, url: string, data: ErrorData): void {
    handleFatalHlsError(
      {
        config: this.host.config,
        issues: this.issues,
        recovery: this.recovery,
        vodRecovery: this.vodRecovery,
        requestSelfRepair: (reason, cancelOnPlaying) => this.requestSelfRepair(reason, cancelOnPlaying),
        stopAllRepair: () => {
          this.recovery.reset();
          this.vodRecovery.reset();
          this.watchdog.stop();
          this.issues.clear();
          this.clearResumeTimer();
          this.host.setSelfRepairing(false);
        },
      },
      hls,
      url,
      data,
    );
  }

  private handleRecoveryExhausted(
    reason = "Live HLS recovery budget was exhausted.",
  ): void {
    this.host.setSelfRepairing(false);
    this.issues.reportLiveRecoveryExhausted(reason);
  }
}
