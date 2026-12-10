import type Hls from "hls.js";
import type { HlsConfig, LevelLoadedData } from "hls.js";

// Used only before the first live playlist exposes timing metadata.
const LIVE_HLS_FALLBACK_SEGMENT_DURATION_SECONDS = 2;
const MAX_LIVE_SYNC_SEGMENTS = 6;
const LIVE_WINDOW_SAFETY_SEGMENTS = 2;
const INITIAL_LIVE_SYNC_SEGMENTS = 4;

/**
 * Tracks a live HLS playlist's segment timing and derives the waits and
 * buffer thresholds that live repair uses from it.
 */
export class HlsLiveTiming {
  private targetDurationSeconds = LIVE_HLS_FALLBACK_SEGMENT_DURATION_SECONDS;
  private observedSegmentDurationSeconds = LIVE_HLS_FALLBACK_SEGMENT_DURATION_SECONDS;

  reset(): void {
    this.targetDurationSeconds = LIVE_HLS_FALLBACK_SEGMENT_DURATION_SECONDS;
    this.observedSegmentDurationSeconds = LIVE_HLS_FALLBACK_SEGMENT_DURATION_SECONDS;
  }

  /** Learns from a loaded live playlist and keeps the player a safe distance from its edge. */
  adapt(hls: Hls, data: LevelLoadedData): void {
    const details = data.details;
    if (!details.live || details.fragments.length === 0) {
      return;
    }

    if (Number.isFinite(details.targetduration) && details.targetduration > 0) {
      this.targetDurationSeconds = details.targetduration;
    }

    const recentDurations = details.fragments
      .map((fragment) => fragment.duration)
      .filter(
        (duration): duration is number =>
          Number.isFinite(duration) && duration > 0,
      )
      .slice(-5)
      .sort((left, right) => left - right);
    if (recentDurations.length > 0) {
      this.observedSegmentDurationSeconds =
        recentDurations[Math.floor(recentDurations.length / 2)];
    }

    const safeSegmentCount = Math.max(
      2,
      Math.min(
        MAX_LIVE_SYNC_SEGMENTS,
        details.fragments.length - LIVE_WINDOW_SAFETY_SEGMENTS,
      ),
    );
    const targetLatency = safeSegmentCount * details.targetduration;
    if (hls.targetLatency !== targetLatency) {
      hls.targetLatency = targetLatency;
    }
  }

  minimumBufferSeconds(): number {
    return Math.max(0.5, this.observedSegmentDurationSeconds);
  }

  refreshDelayMs(): number {
    return Math.max(250, Math.round(this.targetDurationSeconds * 1_000));
  }

  issueGraceMs(): number {
    return Math.max(250, Math.round(this.minimumBufferSeconds() * 1_000));
  }

  recoveryBudgetMs(): number {
    // Three target durations cover the minimum live-window expectation.
    // Before the playlist is parsed, the documented fallback above is used.
    return Math.max(10_000, Math.round(this.targetDurationSeconds * 3_000));
  }
}

/** hls.js settings: live keeps a safe distance from the edge; VOD starts at the beginning. */
export function createHlsConfig(isLive: boolean): Partial<HlsConfig> {
  return isLive
    ? {
        // Keep enough media behind the live edge for providers whose
        // segment fetch time approaches the segment duration.
        liveSyncDurationCount: INITIAL_LIVE_SYNC_SEGMENTS,
        liveMaxLatencyDurationCount: 9,
        maxBufferLength: 30,
      }
    : {
        // VOD starts from the asset beginning. Do not carry live latency
        // controls into a finite playlist.
        startPosition: -1,
        abrEwmaFastVoD: 3,
        abrEwmaSlowVoD: 9,
      };
}
