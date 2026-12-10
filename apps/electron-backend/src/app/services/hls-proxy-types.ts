import {
  CookieJar,
} from "tough-cookie";
import type {
  PlaybackRequestPolicy,
  PlaybackResourceKind,
} from "@arm-nator/shared/interfaces";
import {
  PlaybackCookieSession,
} from "./playback-cookie-session";
import {
  type PlaybackPortalCredentials,
} from "./playback-account-profile.service";
import {
  type AutoPlaybackFormat,
  type InspectedMediaContainer,
} from "./media-response-inspection";
import {
  type PlaybackDiagnosticsStore,
} from "./playback-diagnostics.service";


export interface HlsProxySession {
  id: string;
  url: string;
}

export interface HlsProxySessionInput {
  url: string;
  headers?: Record<string, string>;
  isLive?: boolean;
  requestPolicy?: PlaybackRequestPolicy;
  /** Electron WebContents that owns this session; omitted only in unit tests. */
  ownerId?: number;
}

export interface ProgressiveVodProxySession {
  id: string;
  url: string;
}

export interface MpegTsProxySession {
  id: string;
  url: string;
}

export interface DashProxySession {
  id: string;
  url: string;
}

export interface AutoPlaybackProxySession {
  id: string;
  url: string;
  format: AutoPlaybackFormat;
  container?: InspectedMediaContainer;
  mimeType?: string;
  videoCodecs?: readonly string[];
  audioCodecs?: readonly string[];
  audioOnly?: boolean;
  encrypted?: boolean;
  processingMode?: "direct" | "proxy" | "remux" | "convert";
}

export type ProxyResource = {
  url: string;
  isManifest?: boolean;
  resourceKind?: PlaybackResourceKind;
  isLicense?: boolean;
  licenseHeaders?: Record<string, string>;
  fallbackUrl?: string;
  lastManifest?: { sequence: number; body: string };
  manifestMode?: "live" | "vod" | "unknown";
  progressiveVodCache?: ProgressiveVodCache;
  progressiveVodTotal?: number;
  progressiveVodPrefetch?: Promise<void>;
  progressiveVodPrefetchRange?: ByteRange;
};
export type ProgressiveVodCache = {
  start: number;
  end: number;
  total: number;
  contentType: string | null;
  body: Buffer;
};
export type ByteRangeRequest = { start: number; end: number | null };
export type ByteRange = { start: number; end: number };
export type ProxySession = {
  kind: "hls" | "progressive-vod" | "mpegts" | "dash";
  isLive: boolean;
  sourceUrl: string;
  headers: Record<string, string>;
  sourceOrigin: string;
  requestPolicy: PlaybackRequestPolicy;
  ownerId?: number;
  loginCookieJar?: CookieJar;
  portalCredentials?: PlaybackPortalCredentials;
  portalHeaders?: Record<string, string>;
  resources: Map<string, ProxyResource>;
  resourceIds: Map<string, string>;
  requests: Set<AbortController>;
  activeHandlers: Set<Promise<void>>;
  warmedResponse?: {
    resourceId: string;
    sourceUrl: string;
    method: "GET";
    range: undefined;
    response: Response;
    controller: AbortController;
    requestDiagnostics: ProxyRequestDiagnostics;
    expiresTimer: ReturnType<typeof setTimeout>;
  };
  warmedResponseCleanup?: Promise<void>;
  cookies: PlaybackCookieSession;
  lastUsedAt: number;
};

export type ProxyRequestDiagnostics = {
  requestId: string;
  sessionId: string;
  resourceId: string;
  sourceUrl: string;
  resourceKind: string;
  phase: string;
  upstreamErrorRecorded: boolean;
};

export type AutoPlaybackAttempt = {
  attemptId?: string;
  ownerId?: number;
  cancelled: boolean;
  sessionId?: string;
  controller?: AbortController;
  promise?: Promise<AutoPlaybackProxySession>;
};

export interface HlsPlaybackProxyServiceOptions {
  readonly mpegTsRemuxerPath?: string | null;
  readonly diagnostics?: PlaybackDiagnosticsStore | null;
  /** Test-only startup deadlines; the application uses the bounded 15 second defaults. */
  readonly startupHeaderTimeoutMs?: number;
  readonly startupPrefixTimeoutMs?: number;
  /** Test-only teardown deadline; production teardown has a bounded 5 second deadline. */
  readonly releaseTeardownTimeoutMs?: number;
}
