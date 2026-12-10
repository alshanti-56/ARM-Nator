import {
  CookieJar,
} from "tough-cookie";
import type {
  PlaybackRequestPolicy,
} from "@arm-nator/shared/interfaces";
import {
  withFetchDiagnostics,
} from "./fetch-wire-diagnostics";
import {
  PlaybackCookieSession,
} from "./playback-cookie-session";
import {
  type PlaybackPortalCredentials,
} from "./playback-account-profile.service";
import {
  type PlaybackDiagnosticHeaders,
  type PlaybackDiagnosticsStore,
} from "./playback-diagnostics.service";
import {
  fetchProviderUpstream,
  isHttpUrl,
} from "./hls-proxy-helpers";
import {
  mergeCookieHeaders,
  allUnexpiredCookieHeader,
} from "./hls-proxy-headers";
import type {
  ProxySession,
  ProxyRequestDiagnostics,
} from "./hls-proxy-types";

/** Fetches provider resources for proxy sessions: cookies, account headers and diagnostics. */
export class HlsProxyUpstream {
  constructor(
    private readonly sessions: ReadonlyMap<string, ProxySession>,
    private readonly getDiagnostics: () => PlaybackDiagnosticsStore | undefined,
  ) {}

  async fetchUpstream(
    context: ProxyRequestDiagnostics,
    phase: string,
    requestUrl: string,
    init: RequestInit & { headers: Record<string, string> },
    useAccountPolicy = true,
    explicitCredentialOrigin?: string,
  ): Promise<Response> {
    context.phase = phase;
    context.upstreamErrorRecorded = false;
    const startedAt = Date.now();
    try {
      const session = this.sessions.get(context.sessionId);
      const response = await this.fetchWithPlaybackCookies(
        requestUrl,
        init,
        session?.sourceOrigin,
        useAccountPolicy ? session?.cookies : undefined,
        useAccountPolicy ? session?.loginCookieJar : undefined,
        useAccountPolicy ? session?.portalCredentials : undefined,
        useAccountPolicy ? session?.portalHeaders : undefined,
        useAccountPolicy ? session?.requestPolicy : undefined,
        explicitCredentialOrigin,
        this.getDiagnostics()
          ? (event) => {
            this.getDiagnostics()?.record({
              ...event,
              sourceUrl: context.sourceUrl,
              requestId: context.requestId,
              sessionId: context.sessionId,
              resourceId: context.resourceId,
              phase,
              transport: "electron-main-fetch",
              resourceKind: context.resourceKind,
              activeSessions: this.sessions.size,
            });
          }
          : undefined,
      );
      this.getDiagnostics()?.record({
        event: "upstream-response",
        requestId: context.requestId,
        sourceUrl: context.sourceUrl,
        requestUrl,
        responseUrl: response.url,
        requestHeaders: { ...init.headers },
        responseHeaders: this.responseHeaders(response.headers),
        status: response.status,
        details: response.statusText,
        durationMs: Date.now() - startedAt,
        sessionId: context.sessionId,
        resourceId: context.resourceId,
        phase,
        transport: "electron-main-fetch",
        resourceKind: context.resourceKind,
        activeSessions: this.sessions.size,
      });
      return response;
    } catch (error) {
      context.upstreamErrorRecorded = true;
      this.getDiagnostics()?.record({
        event: "upstream-error",
        requestId: context.requestId,
        sourceUrl: context.sourceUrl,
        requestUrl,
        requestHeaders: { ...init.headers },
        durationMs: Date.now() - startedAt,
        sessionId: context.sessionId,
        resourceId: context.resourceId,
        phase,
        transport: "electron-main-fetch",
        resourceKind: context.resourceKind,
        activeSessions: this.sessions.size,
        error,
      });
      throw error;
    }
  }

  async fetchWithPlaybackCookies(
    requestUrl: string,
    init: RequestInit & { headers: Record<string, string> },
    sourceOrigin: string | undefined,
    cookies: PlaybackCookieSession | undefined,
    loginCookieJar: CookieJar | undefined,
    portalCredentials: PlaybackPortalCredentials | undefined,
    portalHeaders: Record<string, string> | undefined,
    requestPolicy: PlaybackRequestPolicy | undefined,
    explicitCredentialOrigin: string | undefined,
    observe?: Parameters<typeof withFetchDiagnostics>[1],
  ): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "POST") {
      throw new TypeError("Playback proxy supports GET, HEAD, and POST requests only.");
    }
    const redirectMode = init.redirect ?? "follow";
    const initial = new URL(requestUrl);
    if (!isHttpUrl(initial.toString())) {
      throw new TypeError("Playback proxy targets must be HTTP(S) URLs without userinfo.");
    }
    let currentUrl = initial;
    let currentMethod = method;
    let currentBody = init.body;
    const baseHeaders = { ...init.headers };
    if (requestPolicy?.portalCredentials === true && portalHeaders) {
      Object.assign(baseHeaders, portalHeaders);
    }
    let forwardManualCredentials =
      (sourceOrigin !== undefined && currentUrl.origin === sourceOrigin) ||
      (explicitCredentialOrigin !== undefined &&
        currentUrl.origin === explicitCredentialOrigin);
    let redirectCount = 0;
    while (true) {
      const headers = { ...baseHeaders };
      delete headers.cookie;
      if (!forwardManualCredentials && requestPolicy?.portalCredentials !== true) {
        delete headers.authorization;
      }
      if (requestPolicy?.portalCredentials === true && portalCredentials && !headers.authorization) {
        headers.authorization = `Basic ${Buffer.from(
          `${portalCredentials.username}:${portalCredentials.password}`,
          "utf8",
        ).toString("base64")}`;
      }
      const accountCookieHeader = requestPolicy?.loginCookies === true
        ? allUnexpiredCookieHeader(loginCookieJar)
        : undefined;
      const selectedPortalCookieHeader = requestPolicy?.portalCredentials === true
        ? portalHeaders?.cookie
        : undefined;
      const playbackCookieHeader = await cookies?.getCookieHeader(
        currentUrl.toString(),
        forwardManualCredentials,
      );
      const configuredLicenseCookie = explicitCredentialOrigin !== undefined && forwardManualCredentials
        ? baseHeaders.cookie
        : undefined;
      const cookieHeader = mergeCookieHeaders(
        mergeCookieHeaders(playbackCookieHeader, accountCookieHeader),
        mergeCookieHeaders(selectedPortalCookieHeader, configuredLicenseCookie),
      );
      if (cookieHeader) headers.cookie = cookieHeader;
      const response = await (observe
        ? withFetchDiagnostics(
            () => fetchProviderUpstream(currentUrl, {
              ...init,
              method: currentMethod,
              ...(currentMethod === "GET" || currentMethod === "HEAD"
                ? { body: undefined }
                : { body: currentBody }),
              headers,
              redirect: "manual",
            }),
            observe,
          )
        : fetchProviderUpstream(currentUrl, {
            ...init,
            method: currentMethod,
            ...(currentMethod === "GET" || currentMethod === "HEAD"
              ? { body: undefined }
              : { body: currentBody }),
            headers,
            redirect: "manual",
          }));
      const getSetCookie = (
        response.headers as Headers & { getSetCookie?: () => string[] }
      ).getSetCookie;
      const setCookieHeaders = getSetCookie?.call(response.headers);
      if (setCookieHeaders?.length) {
        await cookies?.storeSetCookieHeaders(
          currentUrl.toString(),
          setCookieHeaders,
        );
      }

      const isRedirect = [301, 302, 303, 307, 308].includes(response.status);
      const location = response.headers.get("location");
      if (!isRedirect || location === null || redirectMode === "manual") {
        return response;
      }
      if (redirectMode === "error") {
        await response.body?.cancel().catch(() => undefined);
        throw new TypeError("fetch failed");
      }
      if (redirectCount >= 20) {
        await response.body?.cancel().catch(() => undefined);
        throw new TypeError("fetch failed: redirect count exceeded");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        await response.body?.cancel().catch(() => undefined);
        throw new TypeError("fetch failed: invalid redirect URL");
      }
      if (!isHttpUrl(nextUrl.toString())) {
        await response.body?.cancel().catch(() => undefined);
        throw new TypeError("fetch failed: redirect target must be HTTP(S)");
      }
      await response.body?.cancel().catch(() => undefined);
      if (
        (response.status === 303 && currentMethod !== "HEAD") ||
        ((response.status === 301 || response.status === 302) && currentMethod === "POST")
      ) {
        currentMethod = "GET";
        currentBody = undefined;
        delete baseHeaders["content-type"];
        delete baseHeaders["content-length"];
      }
      if (nextUrl.origin !== currentUrl.origin) {
        forwardManualCredentials = false;
      }
      currentUrl = nextUrl;
      redirectCount += 1;
    }
  }

  responseHeaders(headers: Headers): PlaybackDiagnosticHeaders {
    const result: PlaybackDiagnosticHeaders = {};
    headers.forEach((value, name) => {
      result[name] = value;
    });
    const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] })
      .getSetCookie;
    const cookies = getSetCookie?.call(headers);
    if (cookies?.length) result["set-cookie"] = cookies;
    return result;
  }

  upstreamHeaders(
    session: ProxySession,
    targetUrl: string,
    range: string | undefined,
  ): Record<string, string> {
    const headers = {
      ...session.headers,
      ...(session.requestPolicy.portalCredentials === true
        ? session.portalHeaders ?? {}
        : {}),
    };
    // A manifest may point at a different CDN. Do not forward credentials
    // supplied for the original provider to that host.
    if (
      (session.kind === "hls" || session.kind === "dash") &&
      new URL(targetUrl).origin !== session.sourceOrigin &&
      session.requestPolicy.portalCredentials !== true
    ) {
      delete headers.authorization;
      delete headers.cookie;
      delete headers.sn;
      delete headers["x-user-agent"];
    }
    return {
      ...headers,
      "accept-encoding": "identity",
      "cache-control": "no-cache",
      pragma: "no-cache",
      ...(range ? { range } : {}),
    };
  }
}
