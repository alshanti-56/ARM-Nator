import type Hls from "hls.js";
import { ErrorTypes, type ErrorData } from "hls.js";
import { classifyHlsPlaybackIssue } from "../playback-diagnostics/playback-diagnostics.util";
import type { LivePlaybackRecovery } from "../web-video-support/live-playback-recovery";
import type { VodPlaybackRecovery } from "../web-video-support/vod-playback-recovery";
import type { HlsIssueReporter } from "./art-player-hls-issues";
import {
  type ArtPlayerSourceSessionConfig,
  createArtPlayerSourceMetadata,
} from "./art-player-source-config";

export interface HlsErrorContext {
  readonly config: ArtPlayerSourceSessionConfig;
  readonly issues: HlsIssueReporter;
  readonly recovery: LivePlaybackRecovery;
  readonly vodRecovery: VodPlaybackRecovery;
  requestSelfRepair(reason: string, cancelOnPlaying?: boolean): void;
  /** Stops every retry, watchdog and pending report (the login was refused). */
  stopAllRepair(): void;
}

/**
 * Routes a fatal hls.js error. A refused login (401/403) stops at once so the
 * app can recover the provider session. On live TV a network drop is repaired
 * quietly and a media error is decoded again; movies retry the failed request.
 */
export function handleFatalHlsError(
  ctx: HlsErrorContext,
  hls: Hls,
  url: string,
  data: ErrorData,
): void {
  if (!data.fatal) {
    return;
  }
  const { config } = ctx;
  const issue = classifyHlsPlaybackIssue(
    {
      type: data.type,
      details: data.details,
      fatal: data.fatal,
      message: data.error?.message,
      error: data.error,
      response: data.response,
      networkDetails: data.networkDetails,
    },
    createArtPlayerSourceMetadata(url, "application/x-mpegURL"),
  );
  if (config.providerRecovery?.() && (issue.network?.status === 401 || issue.network?.status === 403)) {
    ctx.stopAllRepair();
    hls.stopLoad();
    config.emitPlaybackIssue(issue);
    return;
  }
  if (config.isLive()) {
    // A network drop is repaired quietly; its issue is reported only if the
    // repair gives up (handleRecoveryExhausted).
    if (data.type === ErrorTypes.MEDIA_ERROR) {
      ctx.issues.deferLiveIssue(hls, issue);
    } else if (data.type !== ErrorTypes.NETWORK_ERROR) {
      config.emitPlaybackIssue(issue);
    }
    if (data.type === ErrorTypes.NETWORK_ERROR) {
      ctx.issues.lastNetworkIssue = issue;
      // Keep the current HLS instance alive while buffered media is still
      // playing. Destroying it here discards the MSE buffer and creates a
      // visible stop even when media remains queued. Recovery remains
      // scheduled, but restart() only replaces the engine after the buffer
      // is nearly exhausted.
      hls.stopLoad();
      ctx.requestSelfRepair(`${data.type}: ${data.details}`, false);
    } else if (data.type === ErrorTypes.MEDIA_ERROR) {
      hls.recoverMediaError();
    } else {
      ctx.recovery.request(`${data.type}: ${data.details}`, {
        cancelOnPlaying: false,
      });
    }
    return;
  }
  ctx.issues.holdVodIssue(issue);
  if (data.type === ErrorTypes.NETWORK_ERROR) {
    ctx.vodRecovery.request("asset", "VOD HLS asset request failed.");
  } else if (data.type === ErrorTypes.MEDIA_ERROR) {
    ctx.vodRecovery.request("media", "VOD HLS media recovery was requested.");
  } else {
    ctx.issues.clear();
    config.emitPlaybackIssue(issue);
  }
}
