import type { ServerResponse } from "node:http";
import type { ProxyResource } from "./hls-proxy-types";
import { copyResponseHeaders } from "./hls-proxy-headers";
import {
  randomBytes,
} from "node:crypto";

export const HLS_CONTENT_TYPE = /(?:application|audio)\/(?:vnd\.apple\.|x-)?mpegurl/i;
/** Resolve an HLS URI against the response URL and reject non-network schemes. */
export function resolveHlsProxyTarget(
  value: string,
  responseUrl: string,
): string | null {
  try {
    const url = new URL(value, responseUrl);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * Rewrites HLS URI lines and URI attributes to opaque, session-scoped paths.
 * The target URL never reaches the renderer, including after a provider redirect.
 */
export function rewriteHlsManifest(
  manifest: string,
  responseUrl: string,
  makeProxyUrl: (targetUrl: string) => string,
): string {
  const rewrite = (value: string): string => {
    const target = resolveHlsProxyTarget(value, responseUrl);
    return target ? makeProxyUrl(target) : value;
  };

  return manifest
    .split(/(\r?\n)/)
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        return part.replace(
          /URI=("([^"]*)"|'([^']*)'|([^,\s]*))/gi,
          (match, _whole, doubleQuoted, singleQuoted, bare) => {
            const value = doubleQuoted ?? singleQuoted ?? bare;
            const rewritten = rewrite(value);
            if (rewritten === value) {
              return match;
            }
            return `URI="${rewritten}"`;
          },
        );
      }
      return part.replace(trimmed, rewrite(trimmed));
    })
    .join("");
}

export function isHlsManifest(contentType: string | null, url: string): boolean {
  return (
    HLS_CONTENT_TYPE.test(contentType ?? "") ||
    new URL(url).pathname.toLowerCase().endsWith(".m3u8")
  );
}

export function isDashManifestUrl(url: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".mpd");
  } catch {
    return false;
  }
}

export function shouldRefreshLiveManifest(status: number): boolean {
  return (
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 406 ||
    status === 410 ||
    status === 429 ||
    status >= 500
  );
}

export function detectManifestMode(manifest: string): "live" | "vod" | "unknown" {
  if (
    /#EXT-X-ENDLIST\s*(?:\r?\n|$)/i.test(manifest) ||
    /#EXT-X-PLAYLIST-TYPE\s*:\s*VOD\s*(?:\r?\n|$)/i.test(manifest)
  ) {
    return "vod";
  }
  if (
    /#EXT-X-TARGETDURATION\s*:/i.test(manifest) ||
    /#EXT-X-MEDIA-SEQUENCE\s*:/i.test(manifest) ||
    /#EXTINF\s*:/i.test(manifest)
  ) {
    return "live";
  }
  return "unknown";
}

export function addLiveManifestRefreshNonce(url: string): string {
  try {
    const refreshed = new URL(url);
    refreshed.searchParams.set(
      "_arm_nator_refresh",
      `${Date.now()}-${randomBytes(6).toString("hex")}`,
    );
    return refreshed.toString();
  } catch {
    return url;
  }
}

export function getHlsMediaSequence(manifest: string): number | null {
  const match = manifest.match(/^#EXT-X-MEDIA-SEQUENCE:(\d+)\s*$/m);
  return match ? Number(match[1]) : null;
}

export interface ServeHlsManifestInput {
  readonly manifest: string;
  readonly resource: ProxyResource;
  readonly upstream: Response;
  readonly response: ServerResponse;
  readonly usedSuccessfulLiveManifestFallback: boolean;
  /** Registers a manifest entry and returns its local proxy URL. */
  readonly localUrl: (target: string) => string;
}

/**
 * Rewrites an HLS playlist so every entry goes through the proxy and sends
 * it. A live playlist that goes backwards (an older media sequence) is
 * answered with the last good playlist instead.
 */
export function serveHlsManifest({
  manifest,
  resource,
  upstream,
  response,
  usedSuccessfulLiveManifestFallback,
  localUrl,
}: ServeHlsManifestInput): void {
  const manifestMode = detectManifestMode(manifest);
  if (manifestMode !== "unknown") {
    resource.manifestMode = manifestMode;
  }
  const sequence = getHlsMediaSequence(manifest);
  const previous = resource.lastManifest;
  const resetAfterFallback =
    usedSuccessfulLiveManifestFallback &&
    resource.manifestMode === "live" &&
    sequence !== null &&
    previous !== undefined &&
    sequence < previous.sequence;
  if (resetAfterFallback) {
    // A successful fallback can land on an encoder that restarted at a
    // lower media sequence, even when its URL is unchanged. Drop only
    // the cached comparison point for this response; ordinary lower
    // sequences still reuse the last known-good manifest.
    resource.lastManifest = undefined;
  }
  const previousForComparison = resetAfterFallback
    ? undefined
    : previous;
  const previousToReuse =
    resource.manifestMode === "live" &&
    sequence !== null &&
    previousForComparison &&
    sequence < previousForComparison.sequence
      ? previousForComparison
      : undefined;
  const body = previousToReuse
    ? previousToReuse.body
    : rewriteHlsManifest(
        manifest,
        upstream.url || resource.url,
        localUrl,
      );
  if (
    resource.manifestMode === "live" &&
    sequence !== null &&
    (resetAfterFallback ||
      !previous ||
      sequence >= previous.sequence)
  ) {
    resource.lastManifest = { sequence, body };
  }
  copyResponseHeaders(upstream, response);
  response.writeHead(upstream.status);
  response.end(body);
}
