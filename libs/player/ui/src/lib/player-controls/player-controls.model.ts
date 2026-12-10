import type { TrackRole, PlayerPreferenceIntent } from '@arm-nator/shared/interfaces';
import type { Signal } from '@angular/core';
import type {
    OpenSubtitlesDownloadedSubtitle,
    PlayerPictureSettings,
    PlayerSubtitleSettings,
} from '@arm-nator/shared/interfaces';

export type { PlayerPictureSettings } from '@arm-nator/shared/interfaces';
export type { PlayerSubtitleSettings } from '@arm-nator/shared/interfaces';

export type PlayerStatus =
    'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

/** Which controls an engine supports. A control is only rendered when its flag is true. */
export interface PlayerControlsCapabilities {
    seek: boolean; // scrub bar / ±10s (VOD)
    volume: boolean;
    audioTracks: boolean;
    subtitles: boolean;
    playbackSpeed: boolean;
    aspectRatio: boolean;
    fullscreen: boolean;
    seriesNavigation: boolean;
    stop: boolean;
    restart: boolean;
    frameStep: boolean;
    pictureAdjustments: boolean;
}

export interface PlayerTrack {
    id: number;
    label: string; // adapter pre-computes the display label
    language?: string;
    role?: TrackRole;
    selected: boolean;
}

/**
 * Content title lines rendered over the player while the controls are visible
 * in fullscreen. Hosts pass display-ready strings; the controls never derive
 * them from playback data.
 */
export interface PlayerMediaTitle {
    /** Movie title, channel name, or series name. */
    primary: string;
    /** Optional second line, e.g. the "S01E03" label for series episodes. */
    secondary?: string | null;
}

export interface PlayerPreset<T> {
    value: T;
    label: string;
}

export interface PlayerControlsState {
    status: PlayerStatus;
    /** Loading/error text for the player surface; '' when nothing to show. */
    statusMessage: string;
    stalled: boolean;
    positionSeconds: number;
    seeking?: boolean;
    durationSeconds: number | null;
    isLive: boolean;
    canSeek: boolean;
    volume: number; // 0..1
    audioTracks: PlayerTrack[];
    subtitleTracks: PlayerTrack[];
    /** True when a subtitle track is active (selected id !== null/off). */
    subtitlesEnabled: boolean;
    playbackSpeed: number;
    speedPresets: ReadonlyArray<PlayerPreset<number>>;
    aspectRatio: string;
    aspectPresets: ReadonlyArray<PlayerPreset<string>>;
    picture: PlayerPictureSettings;
    subtitle: PlayerSubtitleSettings;
    canPreviousEpisode: boolean;
    canNextEpisode: boolean;
}

/** Imperative command surface. All fire-and-forget (void). */
export interface PlayerControlsCommands {
    togglePlay(): void;
    seekTo(seconds: number): void;
    seekBy(deltaSeconds: number): void;
    setVolume(value: number): void; // 0..1
    setAudioTrack(id: number): void;
    setSubtitleTrack(id: number): void; // -1 = off
    setPlaybackSpeed(speed: number): void;
    setAspectRatio(value: string): void;
    setPictureSettings(value: PlayerPictureSettings): void;
    setSubtitleSettings(value: PlayerSubtitleSettings): void;
    setOnlineSubtitle(value: OpenSubtitlesDownloadedSubtitle): void;
}

/**
 * What any engine implements to drive the shared controls. Intentionally has NO
 * component-lifecycle assumptions — a controller may live above the router
 * (background-playback readiness, subissue 04). Episode navigation and
 * fullscreen are NOT here: they are controls-component outputs / DOM affordances.
 */
export interface PlayerController {
    observePreferences?(listener: (intent: PlayerPreferenceIntent) => void): () => void;
    readonly capabilities: Signal<PlayerControlsCapabilities>;
    readonly state: Signal<PlayerControlsState>;
    readonly commands: PlayerControlsCommands;
}

export interface PlayerMediaTelemetry {
    readonly sourceKind?: string;
    readonly resolvedUrl?: string;
    /** Monotonic browser count of video frames presented to the compositor. */
    readonly presentedFrames?: number;
    /** Native backend confirmation that at least one video frame was presented. */
    readonly frameReady?: boolean;
    /** True only when the active media has been identified as audio-only. */
    readonly audioOnly?: boolean;
    /** True while the player repairs a dropped live connection on its own. */
    readonly selfRepairing?: boolean;
    /** Positive decoded-audio evidence when exposed by the engine. */
    readonly audioReady?: boolean;
    /** Current media mute state when the engine exposes it. */
    readonly muted?: boolean;
    readonly container?: string;
    readonly videoCodec?: string;
    readonly audioCodec?: string;
    /** Active hardware-decoder backend reported by the player, when available. */
    readonly hwdecCurrent?: string;
    readonly width?: number;
    readonly height?: number;
    readonly fps?: number;
    readonly bitrate?: number;
    readonly bufferedSeconds?: number;
    readonly bufferAheadSeconds?: number;
    readonly droppedFrames?: number;
    readonly totalFrames?: number;
    readonly eofReason?: string;
}

export interface PlayerNetworkHop {
    readonly url: string;
    readonly status: number;
    readonly location?: string;
}

export interface PlayerNetworkTelemetry {
    readonly requestedUrl: string;
    readonly finalUrl: string;
    readonly status: number;
    readonly statusText: string;
    readonly contentType?: string;
    readonly contentLength?: number;
    readonly headers: Readonly<Record<string, string>>;
    readonly redirectChain: readonly PlayerNetworkHop[];
    readonly detectedLive?: boolean;
    readonly elapsedMs: number;
    readonly error?: string;
}

export interface PlayerEngineTelemetry {
    readonly engine: string;
    readonly available: boolean;
    readonly supportReason?: string;
    readonly sessionId?: string;
    readonly sessionStatus?: string;
    readonly renderingEngine?: string;
    readonly startedAt?: string;
    readonly updatedAt?: string;
}

/** Read-only runtime data emitted to player hosts and diagnostics surfaces. */
export interface PlayerRuntimeSnapshot {
    readonly state: PlayerControlsState;
    readonly capabilities: PlayerControlsCapabilities;
    readonly media?: PlayerMediaTelemetry;
    readonly network?: PlayerNetworkTelemetry;
    readonly engine?: PlayerEngineTelemetry;
}
