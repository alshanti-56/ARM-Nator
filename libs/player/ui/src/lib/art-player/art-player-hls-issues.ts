import type Hls from "hls.js";
import { ErrorTypes } from "hls.js";
import {
  type PlaybackDiagnostic,
  classifyHlsPlaybackIssue,
} from "../playback-diagnostics/playback-diagnostics.util";
import { createArtPlayerSourceMetadata, getBufferAheadSeconds } from "./art-player-source-config";

interface PendingPlaybackIssue {
  kind: "live-hls" | "vod-hls";
  hls?: Hls;
  issue: PlaybackDiagnostic;
  currentTime?: number;
}

export interface HlsIssueHost {
  isDestroyed(): boolean;
  currentHls(): Hls | null;
  currentVideo(): HTMLVideoElement | null;
  currentUrl(): string;
  minimumBufferSeconds(): number;
  issueGraceMs(): number;
  emit(issue: PlaybackDiagnostic): void;
}

/**
 * Decides when an HLS problem reaches the app. While buffered media still
 * plays, the report waits, so a problem the viewer cannot see yet does not
 * restart playback.
 */
export class HlsIssueReporter {
  private pending: PendingPlaybackIssue | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The last network failure seen during live repair, reported if repair gives up. */
  lastNetworkIssue: PlaybackDiagnostic | null = null;

  constructor(private readonly host: HlsIssueHost) {}

  /** Holds a movie (VOD) issue while VOD recovery retries. */
  holdVodIssue(issue: PlaybackDiagnostic): void {
    this.pending = { kind: "vod-hls", issue };
  }

  /** VOD recovery gave up: report once the buffered media runs out. */
  reportVodRecoveryExhausted(): void {
    const pending = this.pending;
    if (!pending || pending.kind !== "vod-hls") {
      return;
    }
    this.deferVodIssueUntilUnavailable(pending.issue);
  }

  /** Live repair gave up: report the last network issue, after any buffered media. */
  reportLiveRecoveryExhausted(reason: string): void {
    const issue =
      this.lastNetworkIssue ??
      classifyHlsPlaybackIssue(
        {
          type: ErrorTypes.NETWORK_ERROR,
          details: reason,
          fatal: true,
        },
        createArtPlayerSourceMetadata(this.host.currentUrl(), "application/x-mpegURL"),
      );
    const video = this.host.currentVideo();
    if (!issue || !video) {
      return;
    }
    if (
      video.paused ||
      getBufferAheadSeconds(video) < this.host.minimumBufferSeconds()
    ) {
      this.lastNetworkIssue = null;
      this.host.emit(issue);
      return;
    }
    const hls = this.host.currentHls();
    if (hls) {
      this.deferLiveIssue(hls, issue);
    } else {
      this.host.emit(issue);
    }
  }

  deferLiveIssue(hls: Hls, issue: PlaybackDiagnostic): void {
    this.clear();
    const video = this.host.currentVideo();
    if (!video) {
      this.host.emit(issue);
      return;
    }
    this.pending = {
      kind: "live-hls",
      hls,
      issue,
      currentTime: video.currentTime,
    };
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const pending = this.pending;
      this.pending = null;
      const currentVideo = this.host.currentVideo();
      if (
        !pending ||
        pending.kind !== "live-hls" ||
        this.host.isDestroyed() ||
        this.host.currentHls() !== pending.hls ||
        !currentVideo
      ) {
        return;
      }
      const isPlaying =
        !currentVideo.paused &&
        pending.currentTime !== undefined &&
        currentVideo.currentTime - pending.currentTime >= 0.05;
      if (
        isPlaying ||
        getBufferAheadSeconds(currentVideo) >= this.host.minimumBufferSeconds()
      ) {
        this.deferLiveIssue(pending.hls as Hls, pending.issue);
        return;
      }
      this.host.emit(pending.issue);
    }, this.host.issueGraceMs());
  }

  clear(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.pending = null;
  }

  private deferVodIssueUntilUnavailable(issue: PlaybackDiagnostic): void {
    this.clear();
    this.pending = { kind: "vod-hls", issue };
    const check = () => {
      this.timer = undefined;
      const pending = this.pending;
      const video = this.host.currentVideo();
      if (
        this.host.isDestroyed() ||
        pending?.kind !== "vod-hls" ||
        pending.issue !== issue ||
        !video
      ) {
        return;
      }
      const bufferAhead = getBufferAheadSeconds(video);
      if (!video.ended && !video.error && bufferAhead > 0.5) {
        this.timer = setTimeout(check, 500);
        return;
      }
      this.pending = null;
      this.host.emit(issue);
    };
    this.timer = setTimeout(check, 500);
  }
}
