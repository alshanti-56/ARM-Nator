import {
  app,
} from "electron";
import path from "path";
import type {
  EmbeddedMpvAudioTrack,
  EmbeddedMpvSessionStatus,
  EmbeddedMpvSubtitleTrack,
  KsPlayerMetalSupport,
  PlayerPictureSettings,
} from "@arm-nator/shared/interfaces";
import {
  DEFAULT_PICTURE,
} from "./ksplayer-metal-native.constants";
import type {
  NativeKsPlayerMetalLiveEmbeddingDiagnostic,
  NativeKsPlayerMetalOperationResult,
} from "./ksplayer-metal-native.types";

export function dedupe(paths: string[]): string[] {
  return [...new Set(paths.filter(Boolean))];
}

export function getResourcesPath(): string | undefined {
  return (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
}

/**
 * Resolve development, compiled-output, and packaged locations used by the
 * native lane. This list deliberately contains only ksplayer_metal.node.
 */
export function getKsPlayerMetalAddonCandidatePaths(): string[] {
  const resourcesPath = getResourcesPath();
  const appPath = app.getAppPath?.();
  const packaged = [
    resourcesPath
      ? path.resolve(
          resourcesPath,
          "app.asar.unpacked",
          "electron-backend",
          "native",
          "ksplayer_metal.node",
        )
      : undefined,
    resourcesPath
      ? path.resolve(
          resourcesPath,
          "app.asar.unpacked",
          "native",
          "ksplayer_metal.node",
        )
      : undefined,
    appPath
      ? path.resolve(
          path.dirname(appPath),
          "app.asar.unpacked",
          "electron-backend",
          "native",
          "ksplayer_metal.node",
        )
      : undefined,
    appPath
      ? path.resolve(
          path.dirname(appPath),
          "app.asar.unpacked",
          "native",
          "ksplayer_metal.node",
        )
      : undefined,
  ];

  const development = [
    path.resolve(
      process.cwd(),
      "apps/electron-backend/native/build/Release/ksplayer_metal.node",
    ),
    path.resolve(__dirname, "native/ksplayer_metal.node"),
    path.resolve(__dirname, "../../native/ksplayer_metal.node"),
  ];

  return app.isPackaged
    ? dedupe(packaged.filter(Boolean) as string[])
    : dedupe([...development, ...(packaged.filter(Boolean) as string[])]);
}

export function stringifyError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function hasOwnHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some(
    (key) => key.toLowerCase() === name.toLowerCase(),
  );
}

export function normalizeSupport(
  value: unknown,
  runtimePath?: string,
): KsPlayerMetalSupport {
  const support = value as Partial<KsPlayerMetalSupport> | null;
  return {
    supported: support?.supported === true,
    ...(typeof support?.reason === "string" ? { reason: support.reason } : {}),
    ...(typeof support?.architecture === "string"
      ? { architecture: support.architecture }
      : {}),
    ...(typeof support?.runtimePath === "string"
      ? { runtimePath: support.runtimePath }
      : runtimePath
        ? { runtimePath }
        : {}),
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isLiveEmbeddingDiagnostic(
  value: unknown,
): value is NativeKsPlayerMetalLiveEmbeddingDiagnostic {
  return (
    isRecord(value) &&
    typeof value.available === "boolean" &&
    typeof value.ok === "boolean" &&
    typeof value.phase === "string" &&
    isRecord(value.childCounts)
  );
}

export function nativeOperationFailureReason(
  value: NativeKsPlayerMetalOperationResult,
  operation: string,
): string {
  return (
    (typeof value.reason === "string" && value.reason) ||
    (typeof value.message === "string" && value.message) ||
    `KSPlayer Metal ${operation} failed.`
  );
}

export function assertNativeOperation(value: unknown, operation: string): void {
  if (!isRecord(value) || value.ok !== false) {
    return;
  }
  throw new Error(
    nativeOperationFailureReason(
      value as NativeKsPlayerMetalOperationResult,
      operation,
    ),
  );
}

export function normalizePicture(value: unknown): PlayerPictureSettings {
  const picture = isRecord(value) ? value : {};
  const numberOrDefault = (key: keyof PlayerPictureSettings): number =>
    typeof picture[key] === "number" && Number.isFinite(picture[key])
      ? picture[key]
      : DEFAULT_PICTURE[key];
  return {
    brightness: numberOrDefault("brightness"),
    contrast: numberOrDefault("contrast"),
    blackLevel: numberOrDefault("blackLevel"),
    saturation: numberOrDefault("saturation"),
    gamma: numberOrDefault("gamma"),
  };
}

export function isValidPicture(picture: PlayerPictureSettings): boolean {
  return (
    Object.keys(DEFAULT_PICTURE) as Array<keyof PlayerPictureSettings>
  ).every((key) => {
    const value = picture[key];
    return (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= -100 &&
      value <= 100
    );
  });
}

const KSPLAYER_ASPECT_PRESETS = new Set([
  "no",
  "16:9",
  "4:3",
  "21:9",
  "2.35:1",
]);

export function isValidAspectOverride(aspect: string): boolean {
  return KSPLAYER_ASPECT_PRESETS.has(aspect);
}

export function normalizeStatus(
  value: unknown,
  paused?: unknown,
): EmbeddedMpvSessionStatus {
  if (value === "disposed") {
    return "closed";
  }
  const statuses: EmbeddedMpvSessionStatus[] = [
    "idle",
    "loading",
    "playing",
    "paused",
    "ended",
    "error",
    "closed",
  ];
  return statuses.includes(value as EmbeddedMpvSessionStatus)
    ? (value as EmbeddedMpvSessionStatus)
    : paused === true
      ? "paused"
      : "idle";
}

export function normalizeTracks<
  T extends EmbeddedMpvAudioTrack | EmbeddedMpvSubtitleTrack,
>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}
