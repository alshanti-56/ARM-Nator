import {
  type ServerResponse,
} from "node:http";
import {
  CookieJar,
} from "tough-cookie";

/** Retain only supported playback headers; credentials are scoped to the source origin. */
export function sanitizeHlsProxyHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  return sanitizeProxyHeaders(
    headers,
    new Set([
      "user-agent",
      "referer",
      "origin",
      "authorization",
      "cookie",
      "sn",
      "x-user-agent",
    ]),
  );
}

/**
 * Retain the headers needed by raw MPEG-TS providers, including Stalker
 * session credentials. These values stay in the Electron main process and
 * are never sent by the renderer to the provider directly.
 */
export function sanitizeMpegTsProxyHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  return sanitizeProxyHeaders(
    headers,
    new Set([
      "accept",
      "authorization",
      "cookie",
      "icy-metadata",
      "origin",
      "referer",
      "sn",
      "user-agent",
      "x-user-agent",
    ]),
  );
}

export function sanitizeProxyHeaders(
  headers: Record<string, string> | undefined,
  accepted: ReadonlySet<string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const normalizedName = name.toLowerCase();
    if (
      accepted.has(normalizedName) &&
      typeof value === "string" &&
      value.trim() &&
      !/[\r\n]/.test(value)
    ) {
      result[normalizedName] = value.trim();
    }
  }
  return result;
}

export function mergeCookieHeaders(
  preferred: string | undefined,
  fallback: string | undefined,
): string | undefined {
  const cookies = new Map<string, string>();
  for (const header of [fallback, preferred]) {
    for (const pair of header?.split(";") ?? []) {
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (name) cookies.set(name, `${name}=${value}`);
    }
  }
  const value = [...cookies.values()].join("; ");
  return value || undefined;
}

export function allUnexpiredCookieHeader(jar: CookieJar | undefined): string | undefined {
  if (!jar) return undefined;
  const now = Date.now();
  const pairs = jar.serializeSync().cookies.flatMap((cookie) => {
    if (!cookie.key || typeof cookie.value !== "string") return [];
    const expires = cookie.expires;
    const expiresAt = expires === undefined || expires === "Infinity"
      ? Number.POSITIVE_INFINITY
      : typeof expires === "number"
        ? expires
        : Date.parse(String(expires));
    if (Number.isFinite(expiresAt) && expiresAt <= now) return [];
    return [`${cookie.key}=${cookie.value}`];
  });
  return pairs.length > 0 ? pairs.join("; ") : undefined;
}

export function sanitizeLicenseHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const forbidden = new Set([
    "connection",
    "content-length",
    "host",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ]);
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const normalizedName = name.toLowerCase();
    if (
      /^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name) &&
      !forbidden.has(normalizedName) &&
      typeof value === "string" &&
      !/[\r\n]/.test(value)
    ) {
      result[normalizedName] = value;
    }
  }
  return result;
}

export function isAllowedRendererOrigin(origin: string | undefined): boolean {
  if (!origin || origin === "null") {
    return true;
  }
  try {
    const url = new URL(origin);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "localhost" ||
        url.hostname === "127.0.0.1" ||
        url.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

export function copyResponseHeaders(
  upstream: Response,
  response: ServerResponse,
  preserveContentLength = false,
): void {
  const encoded = upstream.headers.has("content-encoding");
  const excluded = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "vary",
  ]);
  upstream.headers.forEach((value, name) => {
    const normalizedName = name.toLowerCase();
    if (
      !excluded.has(normalizedName) &&
      !normalizedName.startsWith("access-control-") &&
      normalizedName !== "content-encoding" &&
      ((preserveContentLength && !encoded) ||
        normalizedName !== "content-length")
    ) {
      response.setHeader(name, value);
    }
  });
}
