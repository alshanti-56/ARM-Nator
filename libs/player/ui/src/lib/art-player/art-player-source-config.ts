import type {
  AutoPlaybackPreparation,
  ChannelDrm,
  PlaybackRequestPolicy,
} from "@arm-nator/shared/interfaces";
import type { ManifestParsedData } from "hls.js";
import {
  InlinePlaybackPlayer,
  type PlaybackDiagnostic,
  classifyUnsupportedHlsManifestCodecs,
  createPlaybackSourceMetadata,
} from "../playback-diagnostics/playback-diagnostics.util";
import type { WebVideoControlsAdapter, WebVideoPlaybackIntent } from "../player-controls";
import type { ShakaModuleLoader } from "../shaka-engine/shaka-module.types";
import type { WebVideoControlsSource } from "../web-video-support/web-video-source-controls.bridge";

export interface ArtPlayerSourceSessionConfig {
  controlsAdapter: WebVideoControlsAdapter;
  isLive: () => boolean;
  providerRecovery?: () => boolean;
  startPaused?: boolean;
  showCaptions: () => boolean;
  emitPlaybackIssue: (issue: PlaybackDiagnostic) => void;
  /**
   * True while ArtPlayer is repairing a dropped live connection itself. The
   * app waits for that repair instead of restarting the whole player.
   */
  onSelfRepairChange?: (active: boolean) => void;
  /** DRM config of the active channel, used by the DASH (`mpd`) engine. */
  getDrm?: () => ChannelDrm | undefined;
  /** Test seam for the lazily imported shaka-player module. */
  loadShaka?: ShakaModuleLoader;
  /** Provider headers retained by the main-process HLS transport. */
  hlsRequestHeaders?: Record<string, string>;
  /** Provider headers used by progressive-VOD byte-range requests. */
  mediaRequestHeaders?: Record<string, string>;
  /** Provider headers used by the raw MPEG-TS transport. */
  mpegTsRequestHeaders?: Record<string, string>;
  /** Prepared URL is owned and released by the automatic playback registry. */
  preparedProxy?: AutoPlaybackPreparation;
  requestPolicy?: PlaybackRequestPolicy;
  direct?: boolean;
}

/** What a source engine (HLS, MPEG-TS) needs from the session that owns it. */
export interface ArtPlayerEngineHost {
  readonly config: ArtPlayerSourceSessionConfig;
  isDestroyed(): boolean;
  /** Changes whenever the session switches to another source. */
  sourceGeneration(): number;
  playbackIntent(): WebVideoPlaybackIntent | null;
  bindControlsSource(source: WebVideoControlsSource): void;
  clearControlsSource(): void;
  setSelfRepairing(active: boolean): void;
}

/** Seconds of media buffered ahead of the playhead in its current range. */
export function getBufferAheadSeconds(video: HTMLVideoElement): number {
  const currentTime = video.currentTime;
  for (let index = 0; index < video.buffered.length; index += 1) {
    const start = video.buffered.start(index);
    const end = video.buffered.end(index);
    if (currentTime >= start && currentTime <= end) {
      return Math.max(0, end - currentTime);
    }
  }
  return 0;
}

export function createArtPlayerSourceMetadata(
  url: string,
  mimeType?: string,
  audioCodecs: readonly string[] = [],
  videoCodecs: readonly string[] = [],
) {
  return createPlaybackSourceMetadata({
    url,
    mimeType,
    player: InlinePlaybackPlayer.ArtPlayer,
    audioCodecs,
    videoCodecs,
  });
}

/** An issue when the HLS manifest only lists codecs this browser cannot play. */
export function unsupportedManifestCodecIssue(
  url: string,
  data: ManifestParsedData,
): PlaybackDiagnostic | null {
  const metadata = createArtPlayerSourceMetadata(
    url,
    "application/x-mpegURL",
    data.levels
      .map((level) => level.audioCodec)
      .filter((codec): codec is string => Boolean(codec)),
    data.levels
      .map((level) => level.videoCodec)
      .filter((codec): codec is string => Boolean(codec)),
  );
  return classifyUnsupportedHlsManifestCodecs(metadata);
}
