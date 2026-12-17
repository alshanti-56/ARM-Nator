/**
 * How long ARM-Nator waits for a server before giving up, used by every
 * request tool so the same kind of request behaves the same everywhere.
 */
export const PROVIDER_REQUEST_TIMEOUTS = {
  /** Sign-in, account info, category lists and other small replies. */
  quickMs: 15_000,
  /** Whole channel/movie/series lists and stream links the server must build. */
  largeMs: 30_000,
  /** Peeking at the first bytes of a stream to see whether it answers. */
  streamProbeMs: 12_000,
  /** Movie details and artwork from TMDB. */
  metadataMs: 15_000,
} as const;

const XTREAM_LARGE_ACTIONS = new Set([
  "get_live_streams",
  "get_vod_streams",
  "get_series",
  "get_short_epg",
  "get_simple_data_table",
]);

/** Xtream calls without an action are the sign-in / account-info check. */
export function xtreamRequestTimeoutMs(action?: string): number {
  return action && XTREAM_LARGE_ACTIONS.has(action)
    ? PROVIDER_REQUEST_TIMEOUTS.largeMs
    : PROVIDER_REQUEST_TIMEOUTS.quickMs;
}

/** Stalker builds a playable link on `create_link`, which can take longer. */
export function stalkerRequestTimeoutMs(action?: string): number {
  return action === "create_link"
    ? PROVIDER_REQUEST_TIMEOUTS.largeMs
    : PROVIDER_REQUEST_TIMEOUTS.quickMs;
}
