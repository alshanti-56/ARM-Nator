import type {
  PlaybackResourceKind,
} from "@arm-nator/shared/interfaces";
import {
  MAX_DASH_RESOURCES_PER_SESSION,
  isHttpUrl,
  opaqueId,
} from "./hls-proxy-helpers";
import {
  sanitizeLicenseHeaders,
} from "./hls-proxy-headers";
import type {
  ProxySession,
} from "./hls-proxy-types";

/** Throws when a proxy object belongs to another renderer window. */
export function assertProxyOwner(expectedOwnerId: number | undefined, actualOwnerId: number | undefined, label: string): void {
  if (expectedOwnerId !== undefined && expectedOwnerId !== actualOwnerId) {
    throw new Error(`${label} belongs to another renderer.`);
  }
}

/**
 * Registers a DASH manifest, playlist, segment or key URL with a session and
 * returns its local proxy URL. When the session is full, the oldest media
 * entry is evicted; manifests, playlists and licenses are kept.
 */
export function registerDashResource(
  session: ProxySession,
  targetUrl: string,
  resourceKind: PlaybackResourceKind,
  localUrl: (resourceId: string) => string,
): string {
  if (
    !["manifest", "playlist", "segment", "encryption-key", "license", "unknown"]
      .includes(resourceKind)
  ) {
    throw new Error("The DASH resource kind is invalid.");
  }
  if (!isHttpUrl(targetUrl)) {
    throw new Error("A DASH proxy resource must use an HTTP(S) URL.");
  }
  const key = `dash:${resourceKind}:${targetUrl}`;
  const existingId = session.resourceIds.get(key);
  if (existingId && session.resources.has(existingId)) {
    return localUrl(existingId);
  }
  if (session.resources.size >= MAX_DASH_RESOURCES_PER_SESSION) {
    const rootId = session.resourceIds.get(session.sourceUrl);
    const evictable = [...session.resources.entries()].find(([id, resource]) =>
      id !== rootId &&
      !resource.isLicense &&
      resource.resourceKind !== "manifest" &&
      resource.resourceKind !== "playlist"
    );
    if (!evictable) {
      throw new Error("The DASH proxy resource registry is full.");
    }
    const [evictedId] = evictable;
    session.resources.delete(evictedId);
    for (const [key, id] of session.resourceIds) {
      if (id === evictedId) session.resourceIds.delete(key);
    }
  }
  const resourceId = opaqueId(16);
  session.resourceIds.set(key, resourceId);
  session.resources.set(resourceId, {
    url: targetUrl,
    resourceKind,
    isManifest: resourceKind === "manifest" || resourceKind === "playlist",
  });
  return localUrl(resourceId);
}

/** Registers a DRM license endpoint with a session and returns its local proxy URL. */
export function registerDashLicense(
  session: ProxySession,
  licenseUrl: string,
  licenseHeaders: Record<string, string> | undefined,
  localUrl: (resourceId: string) => string,
): string {
  if (session.requestPolicy.licenseProxy !== true) {
    throw new Error("The DASH license relay was not selected for this playback attempt.");
  }
  if (!isHttpUrl(licenseUrl)) {
    throw new Error("A DASH license endpoint must use an HTTP(S) URL.");
  }
  const resourceId = opaqueId(16);
  session.resources.set(resourceId, {
    url: licenseUrl,
    resourceKind: "license",
    isLicense: true,
    licenseHeaders: sanitizeLicenseHeaders(licenseHeaders),
  });
  return localUrl(resourceId);
}
