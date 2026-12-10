import type {
  IncomingMessage,
  ServerResponse,
} from "node:http";
import {
  opaqueId,
  DASH_REQUEST_ID_HEADER,
  DASH_RESOURCE_KIND_HEADER,
  DASH_UPSTREAM_URI_HEADER,
} from "./hls-proxy-helpers";
import {
  isAllowedRendererOrigin,
} from "./hls-proxy-headers";
import {
  isHlsManifest,
} from "./hls-proxy-manifest";
import type {
  ProxyResource,
  ProxySession,
} from "./hls-proxy-types";

export interface ProxyRoute {
  readonly session: ProxySession;
  readonly resource: ProxyResource;
  readonly sessionId: string;
  readonly resourceId: string;
  /** The player asked for a continuous (open-ended) movie stream. */
  readonly continuousRoute: boolean;
}

/**
 * Checks a player request (origin, method, path) and finds its session and
 * resource. Answers it directly (CORS preflight or an error) and returns null
 * when there is nothing to proxy.
 */
export function routeProxyRequest(
  request: IncomingMessage,
  response: ServerResponse,
  sessions: ReadonlyMap<string, ProxySession>,
): ProxyRoute | null {
  const origin = request.headers.origin;
  if (!isAllowedRendererOrigin(origin)) {
    response.writeHead(403).end();
    return null;
  }
  response.setHeader(
    "Access-Control-Allow-Origin",
    origin === "null" ? "null" : (origin ?? "*"),
  );
  response.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
  response.setHeader(
    "Access-Control-Allow-Headers",
    request.headers["access-control-request-headers"] ??
      "Range, Accept, Content-Type, Authorization",
  );
  response.setHeader(
    "Access-Control-Expose-Headers",
    `Accept-Ranges, Content-Length, Content-Range, Content-Type, Retry-After, ${DASH_UPSTREAM_URI_HEADER}, ${DASH_REQUEST_ID_HEADER}, ${DASH_RESOURCE_KIND_HEADER}`,
  );
  response.setHeader("Vary", "Origin");
  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return null;
  }
  if (
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    request.method !== "POST"
  ) {
    response.writeHead(405).end();
    return null;
  }

  const match = request.url?.match(
    /^(\/hls|\/media|\/stream|\/dash)\/([a-f0-9]{48})\/([a-f0-9]{32})(\/continuous)?$/,
  );
  if (!match) {
    response.writeHead(404).end();
    return null;
  }
  const [, route, sessionId, resourceId] = match;
  if (match[4] && route !== "/media") {
    response.writeHead(404).end();
    return null;
  }
  const session = sessions.get(sessionId);
  const resource = session?.resources.get(resourceId);
  const expectedKind =
    route === "/hls"
      ? "hls"
      : route === "/media"
        ? "progressive-vod"
        : route === "/dash"
          ? "dash"
          : "mpegts";
  if (!session || !resource || session.kind !== expectedKind) {
    response.writeHead(404).end();
    return null;
  }
  if (
    request.method === "POST" &&
    (session.kind !== "dash" || !resource.isLicense)
  ) {
    response.writeHead(405).end();
    return null;
  }
  return { session, resource, sessionId, resourceId, continuousRoute: !!match[4] };
}

// Keep issued URLs valid until the session is released, including across
// playlist refreshes while the player may still request older segments.
export function addResource(session: ProxySession, url: string): string {
  const existingId = session.resourceIds.get(url);
  const existing = existingId && session.resources.get(existingId);
  if (existingId && existing) {
    session.resources.delete(existingId);
    session.resources.set(existingId, existing);
    return existingId;
  }
  const id = opaqueId(16);
  session.resources.set(id, {
    url,
    isManifest: isHlsManifest(null, url),
  });
  session.resourceIds.set(url, id);
  return id;
}
