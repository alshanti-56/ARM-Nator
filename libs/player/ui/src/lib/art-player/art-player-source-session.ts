import type Artplayer from "artplayer";
import type { Option } from "artplayer";
import { createDevLogger } from "@arm-nator/shared/interfaces";
import { InlinePlaybackPlayer } from "../playback-diagnostics/playback-diagnostics.util";
import type { WebVideoPlaybackIntent } from "../player-controls";
import { ShakaVideoSession } from "../shaka-engine/shaka-video-session";
import {
  type WebVideoControlsSource,
  WebVideoSourceControlsBridge,
} from "../web-video-support/web-video-source-controls.bridge";
import { seekVideoToLiveEdge } from "../web-video-support/live-edge-resume";
import { ProgressiveVodProxySession } from "../web-video-support/progressive-vod-proxy-session";
import { awaitPlaybackTeardowns } from "../workspace-player/playback-teardown-registry";
import { setNativeVideoSource } from "../web-video-support/web-video-native-source.util";
import { getPreparedProxyMimeType } from "../web-video-support/prepared-proxy-source.util";
import { ArtPlayerHlsEngine } from "./art-player-hls-engine";
import { ArtPlayerMpegTsEngine } from "./art-player-mpegts-engine";
import type { ArtPlayerEngineHost, ArtPlayerSourceSessionConfig } from "./art-player-source-config";

export type { ArtPlayerSourceSessionConfig } from "./art-player-source-config";

const debugSource = createDevLogger("ArtPlayer source teardown");

/**
 * Owns ArtPlayer's custom source engines and the shared-controls track bridge.
 *
 * A session belongs to one ArtPlayer instance. Its customType callbacks use the
 * callback-local `art` argument and become no-ops after destroy, so ArtPlayer's
 * delayed URL dispatch cannot mutate a newer component player.
 */
export class ArtPlayerSourceSession {
  readonly customType: NonNullable<Option["customType"]> = {
    m3u8: (video, url) => this.hlsEngine.start(video, url),
    mpd: (video, url) => this.startDash(video, url),
    mp4: (video, url) => this.startProgressiveVod(video, url),
    ts: (video, url) => this.startMpegTs(video, url),
    "video/matroska": (video, url) => this.startNative(video, url),
  };

  private player: Artplayer | null = null;
  private controlsBridge: WebVideoSourceControlsBridge | null = null;
  private pendingControlsSource: WebVideoControlsSource = { kind: "native" };
  private readonly progressiveVodProxy = new ProgressiveVodProxySession();
  private readonly hlsEngine: ArtPlayerHlsEngine;
  private readonly mpegTsEngine: ArtPlayerMpegTsEngine;
  private nativeSourceGeneration = 0;
  private readonly unregisterPlaybackIntentListener: () => void;
  private playbackIntent: WebVideoPlaybackIntent | null = null;
  private selfRepairing = false;
  private shakaSession: ShakaVideoSession | null = null;
  private destroyed = false;

  constructor(private readonly config: ArtPlayerSourceSessionConfig) {
    const host: ArtPlayerEngineHost = {
      config,
      isDestroyed: () => this.destroyed,
      sourceGeneration: () => this.nativeSourceGeneration,
      playbackIntent: () => this.playbackIntent,
      bindControlsSource: (source) => this.bindControlsSource(source),
      clearControlsSource: () => this.controlsBridge?.clearSource(),
      setSelfRepairing: (active) => this.setSelfRepairing(active),
    };
    this.mpegTsEngine = new ArtPlayerMpegTsEngine(host);
    this.hlsEngine = new ArtPlayerHlsEngine({
      ...host,
      prepareForSourceChange: (preserve) => this.prepareForSourceChange(preserve),
    });
    this.playbackIntent = config.startPaused ? 'pause' : null;
    this.unregisterPlaybackIntentListener =
      this.config.controlsAdapter.registerPlaybackIntentListener((intent) =>
        this.handlePlaybackIntent(intent),
      );
  }

  attach(player: Artplayer): void {
    if (this.destroyed || this.player) {
      return;
    }

    this.player = player;
    const bridge = new WebVideoSourceControlsBridge({
      video: player.video,
      adapter: this.config.controlsAdapter,
      isLive: this.config.isLive,
      showCaptions: this.config.showCaptions,
    });
    this.controlsBridge = bridge;
    bridge.attach();
    bridge.setSource(this.pendingControlsSource);
  }

  refreshInputs(): void {
    this.controlsBridge?.refreshInputs();
  }

  shouldDeferNativePlaybackError(errorCode?: number): boolean {
    return this.hlsEngine.shouldDeferNativePlaybackError(errorCode);
  }

  resolveDuration(fallbackDuration: number): number {
    const correctedDuration = this.controlsBridge?.readDuration() ?? NaN;
    return Number.isNaN(correctedDuration)
      ? fallbackDuration
      : correctedDuration;
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.unregisterPlaybackIntentListener();
    this.controlsBridge?.destroy();
    this.controlsBridge = null;
    this.hlsEngine.destroy();
    this.mpegTsEngine.destroy();
    this.mpegTsEngine.dispose();
    this.hlsEngine.dispose();
    this.setSelfRepairing(false);
    this.hlsEngine.disposeVodRecovery();
    this.progressiveVodProxy.release();
    this.mpegTsEngine.releaseProxy();
    this.shakaSession?.destroy();
    this.player = null;
  }

  async quiesce(): Promise<void> {
    const shakaSession = this.shakaSession;
    this.destroy();
    await awaitPlaybackTeardowns([
      this.hlsEngine.releaseProxyAndWait(),
      this.progressiveVodProxy.releaseAndWait(),
      this.mpegTsEngine.releaseProxyAndWait(),
      shakaSession?.destroyAndWait() ?? Promise.resolve(),
    ]);
  }

  private startMpegTs(video: HTMLVideoElement, url: string): void {
    if (this.destroyed) {
      return;
    }
    this.prepareForSourceChange();
    this.mpegTsEngine.start(video, url);
  }

  private startDash(video: HTMLVideoElement, url: string): void {
    if (this.destroyed) {
      return;
    }

    this.prepareForSourceChange();
    const session = this.getShakaSession();
    this.bindControlsSource({ kind: "shaka", session });
    session.start(video, url, this.config.getDrm?.(), {
      headers: this.config.mediaRequestHeaders, requestPolicy: this.config.requestPolicy,
      preparedProxy: this.config.preparedProxy, direct: this.config.direct,
      providerRecovery: this.config.providerRecovery?.(),
    });
  }

  private startNative(video: HTMLVideoElement, url: string): void {
    if (this.destroyed) {
      return;
    }

    this.prepareForSourceChange();
    video.preload = "auto";
    video.src = url;
    this.bindControlsSource({ kind: "native" });
  }

  private startProgressiveVod(video: HTMLVideoElement, url: string): void {
    if (this.destroyed) {
      return;
    }

    this.prepareForSourceChange();
    this.bindControlsSource({ kind: "native" });
    const generation = ++this.nativeSourceGeneration;
    const setSource = (sourceUrl: string): void => {
      const mimeType = getPreparedProxyMimeType(this.config.preparedProxy);
      if (mimeType) {
        setNativeVideoSource(video, sourceUrl, mimeType);
      } else {
        video.preload = "auto";
        video.src = sourceUrl;
      }
    };

    void this.progressiveVodProxy
      .load(
        { setSource },
        url,
        this.config.mediaRequestHeaders,
        () => !this.destroyed && generation === this.nativeSourceGeneration,
        this.config.preparedProxy,
        this.config.requestPolicy,
        this.config.direct,
      )
      .then((loaded) => {
        if (
          !loaded ||
          this.destroyed ||
          generation !== this.nativeSourceGeneration
        ) {
          return;
        }
        video.load();
        if (this.playbackIntent !== "pause") {
          const playResult = video.play();
          if (playResult) {
            void playResult.catch(() => undefined);
          }
        }
      })
      .catch((error: unknown) => {
        debugSource("Unable to load the progressive VOD proxy:", error);
      });
  }

  private prepareForSourceChange(preserveHlsRecovery = false): void {
    this.controlsBridge?.clearSource();
    this.nativeSourceGeneration += 1;
    this.progressiveVodProxy.release();
    this.hlsEngine.destroy(!preserveHlsRecovery);
    this.mpegTsEngine.destroy();
    this.shakaSession?.stop();
  }

  private getShakaSession(): ShakaVideoSession {
    this.shakaSession ??= new ShakaVideoSession({
      player: InlinePlaybackPlayer.ArtPlayer,
      emitPlaybackIssue: (issue) => this.config.emitPlaybackIssue(issue),
      showCaptions: this.config.showCaptions,
      loadShaka: this.config.loadShaka,
    });
    return this.shakaSession;
  }

  private bindControlsSource(source: WebVideoControlsSource): void {
    this.pendingControlsSource = source;
    this.controlsBridge?.setSource(source);
  }

  private handlePlaybackIntent(intent: WebVideoPlaybackIntent): void {
    this.playbackIntent = intent;
    this.hlsEngine.notifyPlaybackIntent(intent);
    this.mpegTsEngine.notifyPlaybackIntent(intent);
    if (intent === "play" && this.config.isLive()) {
      if (this.pendingControlsSource.kind === "mpegts") {
        // The shared adapter calls video.play() after notifying listeners.
        // Reconnect on the following microtask so that call cannot toggle the
        // freshly created, already-playing MPEG-TS engine back to paused.
        queueMicrotask(() => this.mpegTsEngine.restartAfterDisconnect());
      } else {
        const video = this.player?.video ?? this.hlsEngine.currentVideo;
        if (video) {
          seekVideoToLiveEdge(
            video,
            this.pendingControlsSource.kind === "hls"
              ? this.hlsEngine.liveSyncPosition
              : null,
          );
        }
      }
      return;
    }
    if (intent === "pause") {
      this.hlsEngine.handlePause();
      this.mpegTsEngine.resetRecovery();
    }
  }

  private setSelfRepairing(active: boolean): void {
    if (this.selfRepairing === active) return;
    this.selfRepairing = active;
    this.config.onSelfRepairChange?.(active);
  }
}
