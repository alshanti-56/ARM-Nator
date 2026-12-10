import type {
  EmbeddedMpvBounds,
  EmbeddedMpvSession,
  EmbeddedMpvSessionStatus,
  KsPlayerMetalControls,
  KsPlayerMetalSupport,
} from "@arm-nator/shared/interfaces";

export interface NativeKsPlayerMetalSessionSnapshot extends Partial<EmbeddedMpvSession> {
  backend: "ksplayer-metal";
  status?: EmbeddedMpvSessionStatus;
  state?: string;
  paused?: boolean;
  resolution?: {
    width?: number;
    height?: number;
  } | null;
  message?: string;
  embedding?: NativeKsPlayerMetalLiveEmbeddingDiagnostic | null;
}

export interface NativeKsPlayerMetalOperationResult {
  ok?: boolean;
  reason?: string;
  message?: string;
}

/**
 * Additive build-smoke result for the native frame-layout path. It is never
 * invoked by normal playback; the optional addon method keeps older v1
 * runtimes loadable while a freshly built runtime can prove embedding safety.
 */
export interface NativeKsPlayerMetalEmbeddingDiagnostic {
  ok: boolean;
  reason?: string;
  initialFrame: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  updatedFrame: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  childCountAfterAttach: number;
  childCountAfterDispose: number;
}

export interface NativeKsPlayerMetalFrameSnapshot {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeKsPlayerMetalViewIdentity {
  className: string;
  role: string;
}

export interface NativeKsPlayerMetalViewSnapshot {
  className: string;
  frame: NativeKsPlayerMetalFrameSnapshot;
  bounds: NativeKsPlayerMetalFrameSnapshot;
  isFlipped: boolean;
  isHidden: boolean;
  childCount: number;
  superview?: NativeKsPlayerMetalViewIdentity | null;
}

export interface NativeKsPlayerMetalLayerSnapshot {
  className: string;
  frame: NativeKsPlayerMetalFrameSnapshot;
  bounds: NativeKsPlayerMetalFrameSnapshot;
  drawableSize: {
    width: number;
    height: number;
  };
  isHidden: boolean;
  contentsScale: number;
}

/**
 * Geometry-only live evidence for an Electron-hosted KSPlayer view. This is
 * intentionally additive and excludes URL/header data even though normal
 * playback snapshots retain their established streamUrl compatibility field.
 */
export interface NativeKsPlayerMetalLiveEmbeddingDiagnostic {
  available: boolean;
  ok: boolean;
  sessionId?: string | null;
  phase: string;
  requestedBounds?: NativeKsPlayerMetalFrameSnapshot | null;
  host?: NativeKsPlayerMetalViewSnapshot | null;
  container?: NativeKsPlayerMetalViewSnapshot | null;
  playerView?: NativeKsPlayerMetalViewSnapshot | null;
  metalPlayView?: NativeKsPlayerMetalViewSnapshot | null;
  metalLayer?: NativeKsPlayerMetalLayerSnapshot | null;
  childCounts: {
    hostBeforeAttach?: number | null;
    hostAfterAttach?: number | null;
    containerBeforePlayerAttach?: number | null;
    containerAfterPlayerAttach?: number | null;
    containerAfterPlayerDispose?: number | null;
    hostAfterDispose?: number | null;
  };
  reason?: string | null;
}

export interface NativeKsPlayerMetalAddon {
  getSupport(): KsPlayerMetalSupport;
  prepare(): KsPlayerMetalSupport | NativeKsPlayerMetalOperationResult | void;
  diagnoseEmbedding?():
    NativeKsPlayerMetalEmbeddingDiagnostic | NativeKsPlayerMetalOperationResult;
  getEmbeddingDiagnostic?(
    sessionId?: string,
  ):
    | NativeKsPlayerMetalLiveEmbeddingDiagnostic
    | NativeKsPlayerMetalOperationResult;
  createSession(
    sessionId: string,
    nativeHandle: Buffer,
    bounds: EmbeddedMpvBounds,
  ): unknown;
  load(
    sessionId: string,
    url: string,
    headers: Record<string, string>,
  ): unknown;
  setBounds(sessionId: string, bounds: EmbeddedMpvBounds): unknown;
  setPaused(sessionId: string, paused: boolean): unknown;
  seek(sessionId: string, seconds: number): unknown;
  setVolume(sessionId: string, volume: number): unknown;
  setAudioTrack(sessionId: string, trackId: number): unknown;
  setSubtitleTrack(sessionId: string, trackId: number): unknown;
  setSubtitleFile(sessionId: string, filePath: string): unknown;
  setSubtitleSettings(sessionId: string, settingsJSON: string): unknown;
  setPlaybackSpeed(sessionId: string, speed: number): unknown;
  setDisplayMode(sessionId: string, mode: string): unknown;
  setAspect?(sessionId: string, aspect: string): unknown;
  setPicture?(sessionId: string, pictureJSON: string): unknown;
  getSupportedControls(sessionId?: string): KsPlayerMetalControls;
  getSnapshot(sessionId: string): NativeKsPlayerMetalSessionSnapshot | null;
  disposeSession(sessionId: string): unknown;
  disposeAll(): unknown;
}

export interface KsPlayerMetalRuntimeSession {
  id: string;
  title: string;
  streamUrl: string;
  volume: number;
  startedAt: string;
  updatedAt: string;
  lastPayloadKey: string;
  lastStatus: EmbeddedMpvSessionStatus | null;
}

export interface RendererLifecycleWatch {
  window: Electron.BrowserWindow;
  webContents: Electron.WebContents;
  onRenderProcessGone: (
    event: Electron.Event,
    details: Electron.RenderProcessGoneDetails,
  ) => void;
  onDidNavigate: () => void;
  onWebContentsDestroyed: () => void;
  onWindowClosed: () => void;
}
