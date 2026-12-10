import type { PlaybackDiagnosticInput } from "./playback-diagnostics.service";
import { PlaybackCookieSession } from "./playback-cookie-session";
import { playbackAccountProfiles } from "./playback-account-profile.service";
import { opaqueId } from "./hls-proxy-helpers";
import { sanitizeHlsProxyHeaders, sanitizeMpegTsProxyHeaders } from "./hls-proxy-headers";
import { isDashManifestUrl, isHlsManifest } from "./hls-proxy-manifest";
import type { HlsProxySessionInput, ProxySession } from "./hls-proxy-types";

/**
 * Builds the record for a new proxy session: cleaned request headers, the
 * account's saved cookies or portal login when the policy allows them, and the
 * root resource the player asks for first.
 */
export function buildProxySession(
  kind: ProxySession["kind"],
  input: HlsProxySessionInput,
): { session: ProxySession; rootId: string } {
  const rootId = opaqueId(16);
  const sourceOrigin = new URL(input.url).origin;
  const headers =
    kind === "mpegts"
      ? sanitizeMpegTsProxyHeaders(input.headers)
      : sanitizeHlsProxyHeaders(input.headers);
  const profile = input.requestPolicy?.accountRef
    ? playbackAccountProfiles.snapshot(input.requestPolicy.accountRef)
    : {};
  const session: ProxySession = {
    kind,
    isLive: input.isLive ?? true,
    sourceUrl: input.url,
    sourceOrigin,
    headers,
    requestPolicy: { ...input.requestPolicy },
    ...(input.ownerId === undefined ? {} : { ownerId: input.ownerId }),
    ...(input.requestPolicy?.loginCookies && profile.cookies
      ? { loginCookieJar: profile.cookies }
      : {}),
    ...(input.requestPolicy?.portalCredentials && profile.portalCredentials
      ? { portalCredentials: profile.portalCredentials }
      : {}),
    ...(input.requestPolicy?.portalCredentials && profile.portalHeaders
      ? { portalHeaders: profile.portalHeaders }
      : {}),
    cookies: new PlaybackCookieSession(sourceOrigin, headers.cookie),
    resources: new Map([
      [
        rootId,
        {
          url: input.url,
          fallbackUrl: input.url,
          isManifest:
            (kind === "hls" && isHlsManifest(null, input.url)) ||
            (kind === "dash" && isDashManifestUrl(input.url)),
          ...(kind === "dash" ? { resourceKind: "manifest" as const } : {}),
        },
      ],
    ]),
    resourceIds: new Map([[input.url, rootId]]),
    requests: new Set(),
    activeHandlers: new Set(),
    lastUsedAt: Date.now(),
  };
  return { session, rootId };
}

/** The local address a player uses for a session's root resource. */
export function localSessionUrl(
  port: number,
  kind: ProxySession["kind"],
  sessionId: string,
  rootId: string,
): string {
  const route =
    kind === "hls"
      ? "hls"
      : kind === "progressive-vod"
        ? "media"
        : kind === "dash"
          ? "dash"
          : "stream";
  return `http://127.0.0.1:${port}/${route}/${sessionId}/${rootId}`;
}

/** The diagnostics record written at each step of releasing a session. */
export function releaseDiagnostic(
  event: string,
  sessionId: string,
  session: ProxySession,
  activeSessions: number,
  error?: unknown,
  timeoutMs?: number,
): PlaybackDiagnosticInput {
  return {
    event,
    operation: "session-release",
    sessionId,
    resourceId: session.resources.keys().next().value,
    sourceUrl: session.sourceUrl,
    phase: "release",
    transport: "electron-main-fetch",
    resourceKind: session.kind,
    activeSessions,
    details: [
      `activeHandlers=${session.activeHandlers.size}`,
      ...(timeoutMs === undefined ? [] : [`timeoutMs=${timeoutMs}`]),
    ].join(";"),
    ...(error === undefined ? {} : { error }),
  };
}

/**
 * Stops everything a session still has open: the warmed response, in-flight
 * provider requests and running request handlers. Throws the first failure.
 */
export async function teardownProxySession(session: ProxySession): Promise<void> {
  const warm = session.warmedResponse;
  session.warmedResponse = undefined;
  if (warm) clearTimeout(warm.expiresTimer);
  for (const request of session.requests) request.abort();
  let cancelWarm: Promise<void> | undefined;
  try {
    cancelWarm = warm?.response.body?.cancel().catch(() => undefined);
  } catch (error) {
    cancelWarm = Promise.reject(error);
  }
  const results = await Promise.allSettled([
    ...(cancelWarm ? [cancelWarm] : []),
    ...(session.warmedResponseCleanup ? [session.warmedResponseCleanup] : []),
    ...session.activeHandlers,
  ]);
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}
