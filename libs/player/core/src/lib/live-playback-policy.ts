import type { PlaybackFailureCategory } from './playback-attempt-manager';

/*
 * Live providers drop connections routinely: one-connection plans, node
 * restarts, playlist hiccups. A live channel gets more, slower reconnects over
 * a longer window than a movie before Auto gives up, so a short provider
 * problem does not end the channel.
 */
export const LIVE_MAX_ATTEMPTS_PER_EPISODE = 10;
export const LIVE_MAX_AUTOMATIC_REPLACEMENTS = 20;
export const LIVE_TOTAL_BUDGET_MS = 180_000;
/**
 * While a player repairs a dropped live connection itself (ArtPlayer reloads
 * the stream and keeps its buffered video), Auto waits this long before it
 * replaces the whole player. ArtPlayer's own repair gives up within 30 s.
 */
export const LIVE_SELF_REPAIR_GRACE_MS = 45_000;
const LIVE_RETRY_DELAYS_MS = [1_000, 3_000, 5_000, 10_000, 15_000, 20_000];

export function liveRetryDelayMs(retryCount: number): number {
    return LIVE_RETRY_DELAYS_MS[Math.min(retryCount, LIVE_RETRY_DELAYS_MS.length - 1)];
}

/**
 * Once a live channel has played, its source and account are known to be
 * good. Providers answer reconnects with 403/404/406 while they still count
 * the dropped connection, so these failures are retried instead of stopping.
 */
export function isLiveReconnectable(category: PlaybackFailureCategory): boolean {
    return category === 'account' || category === 'resource' || category === 'unknown';
}
