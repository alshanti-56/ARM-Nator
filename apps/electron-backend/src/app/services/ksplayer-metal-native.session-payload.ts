import type {
  EmbeddedMpvAudioTrack,
  EmbeddedMpvSubtitleTrack,
  KsPlayerMetalSession,
} from "@arm-nator/shared/interfaces";
import { BACKEND, DEFAULT_PICTURE } from "./ksplayer-metal-native.constants";
import type {
  KsPlayerMetalRuntimeSession,
  NativeKsPlayerMetalSessionSnapshot,
} from "./ksplayer-metal-native.types";
import {
  normalizePicture,
  normalizeStatus,
  normalizeTracks,
} from "./ksplayer-metal-native.util";

/**
 * Turns the native player's raw status report into the session shape the
 * app's player screen reads. Missing or malformed fields fall back to the
 * values the app already had.
 */
export function buildKsPlayerMetalSessionPayload(
  session: KsPlayerMetalRuntimeSession,
  snapshot: NativeKsPlayerMetalSessionSnapshot,
): KsPlayerMetalSession {
  const resolution = snapshot.resolution;
  const videoWidth =
    typeof snapshot.videoWidth === "number"
      ? snapshot.videoWidth
      : typeof resolution?.width === "number"
        ? resolution.width
        : undefined;
  const videoHeight =
    typeof snapshot.videoHeight === "number"
      ? snapshot.videoHeight
      : typeof resolution?.height === "number"
        ? resolution.height
        : undefined;
  const snapshotError =
    typeof snapshot.error === "string"
      ? snapshot.error
      : typeof snapshot.message === "string"
        ? snapshot.message
        : undefined;

  const payload: KsPlayerMetalSession = {
    id: session.id,
    backend: BACKEND,
    title: session.title,
    streamUrl: snapshot.streamUrl || session.streamUrl,
    status: normalizeStatus(
      snapshot.status ?? snapshot.state,
      snapshot.paused,
    ),
    frameReady: snapshot.frameReady === true,
    positionSeconds: nonNegativeNumber(snapshot.positionSeconds),
    durationSeconds:
      typeof snapshot.durationSeconds === "number"
        ? Math.max(0, snapshot.durationSeconds)
        : null,
    volume:
      typeof snapshot.volume === "number" ? snapshot.volume : session.volume,
    audioTracks: normalizeTracks<EmbeddedMpvAudioTrack>(snapshot.audioTracks),
    selectedAudioTrackId:
      typeof snapshot.selectedAudioTrackId === "number"
        ? snapshot.selectedAudioTrackId
        : null,
    subtitleTracks: normalizeTracks<EmbeddedMpvSubtitleTrack>(
      snapshot.subtitleTracks,
    ),
    selectedSubtitleTrackId:
      typeof snapshot.selectedSubtitleTrackId === "number"
        ? snapshot.selectedSubtitleTrackId
        : null,
    playbackSpeed:
      typeof snapshot.playbackSpeed === "number" ? snapshot.playbackSpeed : 1,
    aspectOverride:
      typeof snapshot.aspectOverride === "string"
        ? snapshot.aspectOverride
        : "no",
    picture: normalizePicture(snapshot.picture),
    ...(typeof videoWidth === "number" ? { videoWidth } : {}),
    ...(typeof videoHeight === "number" ? { videoHeight } : {}),
    ...(typeof snapshot.container === "string"
      ? { container: snapshot.container }
      : {}),
    ...(typeof snapshot.videoCodec === "string"
      ? { videoCodec: snapshot.videoCodec }
      : {}),
    ...(typeof snapshot.audioCodec === "string"
      ? { audioCodec: snapshot.audioCodec }
      : {}),
    ...(typeof snapshot.hwdecCurrent === "string"
      ? { hwdecCurrent: snapshot.hwdecCurrent }
      : {}),
    ...(typeof snapshot.fps === "number" ? { fps: snapshot.fps } : {}),
    ...(typeof snapshot.bitrate === "number"
      ? { bitrate: snapshot.bitrate }
      : {}),
    ...(typeof snapshot.droppedFrames === "number"
      ? { droppedFrames: snapshot.droppedFrames }
      : {}),
    ...(typeof snapshot.bufferedSeconds === "number"
      ? { bufferedSeconds: snapshot.bufferedSeconds }
      : {}),
    startedAt: session.startedAt,
    updatedAt: new Date().toISOString(),
    ...(snapshotError ? { error: snapshotError } : {}),
  };
  return payload;
}

export function createPlaceholderKsPlayerMetalSession(
  id: string,
  title: string,
  startedAt: string,
  volume: number,
): KsPlayerMetalSession {
  return {
    id,
    backend: BACKEND,
    title,
    streamUrl: "",
    status: "idle",
    positionSeconds: 0,
    durationSeconds: null,
    volume,
    audioTracks: [],
    selectedAudioTrackId: null,
    subtitleTracks: [],
    selectedSubtitleTrackId: null,
    playbackSpeed: 1,
    aspectOverride: "no",
    picture: { ...DEFAULT_PICTURE },
    startedAt,
    updatedAt: new Date().toISOString(),
  };
}

export function createClosedKsPlayerMetalSession(
  session: KsPlayerMetalRuntimeSession,
): KsPlayerMetalSession {
  return {
    id: session.id,
    backend: BACKEND,
    title: session.title,
    streamUrl: session.streamUrl,
    status: "closed",
    positionSeconds: 0,
    durationSeconds: null,
    volume: session.volume,
    audioTracks: [],
    selectedAudioTrackId: null,
    subtitleTracks: [],
    selectedSubtitleTrackId: null,
    playbackSpeed: 1,
    aspectOverride: "no",
    picture: { ...DEFAULT_PICTURE },
    startedAt: session.startedAt,
    updatedAt: new Date().toISOString(),
  };
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, value)
    : 0;
}
