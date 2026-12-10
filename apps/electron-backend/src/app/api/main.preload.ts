import type {
  StalkerSearchRequestPayload,
  StalkerSearchPageResponse,
} from '@arm-nator/shared/interfaces';
import type {
  StalkerRequestPayload,
} from '@arm-nator/shared/interfaces';
/* eslint-disable max-lines */
import { contextBridge, ipcRenderer } from 'electron';
import {
    createPreloadPerformanceCapture,
    toPreloadPerformanceTargetMethod,
} from './preload-performance-capture';
import type {
    EmbeddedMpvBounds,
    EmbeddedMpvSession,
    OpenSubtitlesSearchRequest,
    OpenSubtitlesSearchResult,
    OpenSubtitlesDownloadRequest,
    OpenSubtitlesDownloadedSubtitle,
    ElectronBridgeApi,
    CredentialTestBatchStartRequest,
    CredentialTestProgress,
    ElectronBridgeDbOperationEvent,
    ElectronBridgeWindowState,
    ExternalPlayerSession,
    PlaybackPositionData,
    PortalDebugEvent,
    Settings,
} from '@arm-nator/shared/interfaces';
import type {
    BrowserViewCommand,
    BrowserViewBounds,
    BrowserViewBoundsTarget,
    BrowserViewMode,
    BrowserViewState,
} from '@arm-nator/shared/interfaces';
import {
    DEBUG_TRACE_EVENT_CHANNEL,
    isPerformanceCaptureEnabled,
    isRendererApiTraceEnabled,
    roundTraceDuration,
    summarizeForTrace,
} from '../services/debug-trace';
import {
    KSPLAYER_METAL_SESSION_UPDATE,
} from '@arm-nator/shared/interfaces';

import { preloadPlayerApi } from './main.preload.player-api';
import { preloadDatabaseApi } from './main.preload.database-api';

const PORTAL_DEBUG_EVENT = 'PORTAL_DEBUG_EVENT';
const EXTERNAL_PLAYER_SESSION_UPDATE = 'EXTERNAL_PLAYER_SESSION_UPDATE';
const EMBEDDED_MPV_SESSION_UPDATE = 'EMBEDDED_MPV_SESSION_UPDATE';
const DB_OPERATION_EVENT = 'DB_OPERATION_EVENT';
const WINDOW_MINIMIZE = 'WINDOW:MINIMIZE';
const WINDOW_TOGGLE_MAXIMIZE = 'WINDOW:TOGGLE_MAXIMIZE';
const WINDOW_CLOSE = 'WINDOW:CLOSE';
const WINDOW_GET_STATE = 'WINDOW:GET_STATE';
const WINDOW_STATE_CHANGED = 'WINDOW:STATE_CHANGED';
const CREDENTIAL_TESTER_IPC = {
    cancel: 'IPTV_CREDENTIAL_TEST_CANCEL',
    progress: 'IPTV_CREDENTIAL_TEST_PROGRESS',
    start: 'IPTV_CREDENTIAL_TEST_START',
} as const;
const BROWSER_VIEW_CLOSE = 'BROWSER:CLOSE';
const BROWSER_VIEW_COMMAND = 'BROWSER:COMMAND';
const BROWSER_VIEW_OPEN = 'BROWSER:OPEN';
const BROWSER_VIEW_SET_BOUNDS = 'BROWSER:SET_BOUNDS';
const BROWSER_VIEW_UPDATE = 'BROWSER:UPDATE';

const dbSaveContentProgressListeners = new Set<
    (
        event: Electron.IpcRendererEvent,
        data: ElectronBridgeDbOperationEvent
    ) => void
>();

const shouldTraceRendererApi = isRendererApiTraceEnabled();
const shouldCapturePerformance = isPerformanceCaptureEnabled();
const preloadPerformanceCapture = createPreloadPerformanceCapture(
    shouldCapturePerformance,
    (channel, marker) => ipcRenderer.send(channel, marker)
);

function emitRendererTrace(payload: {
    method: string;
    phase: 'start' | 'success' | 'error';
    args?: unknown;
    durationMs?: number;
    error?: unknown;
    result?: unknown;
}): void {
    if (!shouldTraceRendererApi) {
        return;
    }

    ipcRenderer.send(DEBUG_TRACE_EVENT_CHANNEL, payload);
}

function wrapElectronApi<T extends object>(api: T): T {
    if (!shouldTraceRendererApi && !shouldCapturePerformance) {
        return api;
    }

    return Object.fromEntries(
        Object.entries(api).map(([name, value]) => {
            if (
                typeof value !== 'function' ||
                name.startsWith('on') ||
                name.startsWith('remove') ||
                (!shouldTraceRendererApi &&
                    !toPreloadPerformanceTargetMethod(name))
            ) {
                return [name, value];
            }

            const original = value as (...args: unknown[]) => unknown;

            return [
                name,
                (...args: unknown[]) => {
                    const startedAt = shouldTraceRendererApi
                        ? (globalThis.performance?.now?.() ?? Date.now())
                        : 0;
                    if (shouldTraceRendererApi) {
                        emitRendererTrace({
                            args: summarizeForTrace(args),
                            method: name,
                            phase: 'start',
                        });
                    }
                    const performanceCall = preloadPerformanceCapture.start(
                        name,
                        args
                    );

                    try {
                        const result = original(...args);

                        if (
                            result &&
                            typeof (result as PromiseLike<unknown>).then ===
                                'function'
                        ) {
                            return (result as Promise<unknown>)
                                .then((resolvedValue) => {
                                    if (shouldTraceRendererApi) {
                                        emitRendererTrace({
                                            durationMs: roundTraceDuration(
                                                (globalThis.performance?.now?.() ??
                                                    Date.now()) - startedAt
                                            ),
                                            method: name,
                                            phase: 'success',
                                            result: summarizeForTrace(
                                                resolvedValue
                                            ),
                                        });
                                    }
                                    preloadPerformanceCapture.success(
                                        performanceCall,
                                        resolvedValue
                                    );
                                    return resolvedValue;
                                })
                                .catch((error: unknown) => {
                                    if (shouldTraceRendererApi) {
                                        emitRendererTrace({
                                            durationMs: roundTraceDuration(
                                                (globalThis.performance?.now?.() ??
                                                    Date.now()) - startedAt
                                            ),
                                            error: summarizeForTrace(error),
                                            method: name,
                                            phase: 'error',
                                        });
                                    }
                                    preloadPerformanceCapture.error(
                                        performanceCall
                                    );
                                    throw error;
                                });
                        }

                        if (shouldTraceRendererApi) {
                            emitRendererTrace({
                                durationMs: roundTraceDuration(
                                    (globalThis.performance?.now?.() ??
                                        Date.now()) - startedAt
                                ),
                                method: name,
                                phase: 'success',
                                result: summarizeForTrace(result),
                            });
                        }
                        preloadPerformanceCapture.success(
                            performanceCall,
                            result
                        );

                        return result;
                    } catch (error) {
                        if (shouldTraceRendererApi) {
                            emitRendererTrace({
                                durationMs: roundTraceDuration(
                                    (globalThis.performance?.now?.() ??
                                        Date.now()) - startedAt
                                ),
                                error: summarizeForTrace(error),
                                method: name,
                                phase: 'error',
                            });
                        }
                        preloadPerformanceCapture.error(performanceCall);
                        throw error;
                    }
                },
            ];
        })
    ) as T;
}

const electronApi: ElectronBridgeApi = {
    captureWebVideoFrame: (bounds: EmbeddedMpvBounds) => ipcRenderer.invoke('PLAYER:CAPTURE_WEB_FRAME', bounds),
    registerBrowserGuest: (id: number, mode: BrowserViewMode) => ipcRenderer.invoke('BROWSER:REGISTER_GUEST', id, mode),
    onBrowserGuestSurfaces: callback => {
        const listener = (_event: Electron.IpcRendererEvent, surfaces: Parameters<typeof callback>[0]) => callback(surfaces);
        ipcRenderer.on('BROWSER:GUEST_SURFACES', listener);
        return () => ipcRenderer.removeListener('BROWSER:GUEST_SURFACES', listener);
    },
    openBrowserView: (mode: BrowserViewMode, url?: string) =>
        ipcRenderer.invoke(BROWSER_VIEW_OPEN, mode, url) as Promise<BrowserViewState>,
    setBrowserViewBounds: (
        bounds: BrowserViewBounds,
        target?: BrowserViewBoundsTarget
    ) => ipcRenderer.invoke(BROWSER_VIEW_SET_BOUNDS, bounds, target),
    executeBrowserCommand: (command: BrowserViewCommand) =>
        ipcRenderer.invoke(BROWSER_VIEW_COMMAND, command) as Promise<BrowserViewState | null>,
    closeBrowserView: (mode?: BrowserViewMode, terminate?: boolean) =>
        ipcRenderer.invoke(BROWSER_VIEW_CLOSE, mode, terminate),
    onBrowserViewUpdate: (callback: (state: BrowserViewState) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, state: BrowserViewState) =>
            callback(state);
        ipcRenderer.on(BROWSER_VIEW_UPDATE, handler);
        return () => ipcRenderer.off(BROWSER_VIEW_UPDATE, handler);
    },
    // Player error listener
    onPlayerError: (
        callback: (data: {
            player: string;
            error: string;
            originalError: string;
        }) => void
    ) => {
        ipcRenderer.on('player-error', (_event, data) => callback(data));
    },
    onPortalDebugEvent: (callback: (data: PortalDebugEvent) => void) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            data: PortalDebugEvent
        ) => callback(data);
        ipcRenderer.on(PORTAL_DEBUG_EVENT, handler);
        return () => ipcRenderer.off(PORTAL_DEBUG_EVENT, handler);
    },
    // Playback position update listener - returns unsubscribe function
    onPlaybackProgressFlush: (callback: () => Promise<string | null>) => {
        const handler = (_event: Electron.IpcRendererEvent, id: unknown) => {
            if (typeof id !== 'string') return;
            void Promise.resolve().then(callback).then(
                error => ipcRenderer.send('PLAYBACK_PROGRESS_FLUSHED', id, error ?? undefined),
                error => ipcRenderer.send('PLAYBACK_PROGRESS_FLUSHED', id, error instanceof Error ? error.message : String(error)),
            );
        };
        ipcRenderer.on('PLAYBACK_PROGRESS_FLUSH', handler);
        return () => ipcRenderer.off('PLAYBACK_PROGRESS_FLUSH', handler);
    },
    onPlaybackPositionUpdate: (
        callback: (data: PlaybackPositionData) => void
    ) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            data: PlaybackPositionData
        ) => callback(data);
        ipcRenderer.on('playback-position-update', handler);
        return () => ipcRenderer.off('playback-position-update', handler);
    },
    onExternalPlayerSessionUpdate: (
        callback: (data: ExternalPlayerSession) => void
    ) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            data: ExternalPlayerSession
        ) => callback(data);
        ipcRenderer.on(EXTERNAL_PLAYER_SESSION_UPDATE, handler);
        return () => ipcRenderer.off(EXTERNAL_PLAYER_SESSION_UPDATE, handler);
    },
    onEmbeddedMpvSessionUpdate: (
        callback: (data: EmbeddedMpvSession) => void
    ) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            data: EmbeddedMpvSession
        ) => callback(data);
        ipcRenderer.on(EMBEDDED_MPV_SESSION_UPDATE, handler);
        return () => ipcRenderer.off(EMBEDDED_MPV_SESSION_UPDATE, handler);
    },
    onKsPlayerMetalSessionUpdate: (
        callback: (data: EmbeddedMpvSession) => void
    ) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            data: EmbeddedMpvSession
        ) => callback(data);
        ipcRenderer.on(KSPLAYER_METAL_SESSION_UPDATE, handler);
        return () => ipcRenderer.off(KSPLAYER_METAL_SESSION_UPDATE, handler);
    },
    onDbOperationEvent: (
        callback: (data: ElectronBridgeDbOperationEvent) => void
    ) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            data: ElectronBridgeDbOperationEvent
        ) => callback(data);
        ipcRenderer.on(DB_OPERATION_EVENT, handler);
        return () => ipcRenderer.off(DB_OPERATION_EVENT, handler);
    },
    // DB save content progress listener
    onDbSaveContentProgress: (callback: (count: number) => void) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            data: ElectronBridgeDbOperationEvent
        ) => {
            if (
                data.operation !== 'save-content' ||
                data.status !== 'progress'
            ) {
                return;
            }

            callback(data.increment ?? data.current ?? 0);
        };

        dbSaveContentProgressListeners.add(handler);
        ipcRenderer.on(DB_OPERATION_EVENT, handler);
    },
    // Remove DB save content progress listener
    removeDbSaveContentProgress: () => {
        dbSaveContentProgressListeners.forEach((handler) => {
            ipcRenderer.off(DB_OPERATION_EVENT, handler);
        });
        dbSaveContentProgressListeners.clear();
    },
    getAppVersion: () => ipcRenderer.invoke('get-app-version'),
    platform: process.platform,
    minimizeWindow: () => ipcRenderer.invoke(WINDOW_MINIMIZE),
    toggleMaximizeWindow: () => ipcRenderer.invoke(WINDOW_TOGGLE_MAXIMIZE),
    closeWindow: () => ipcRenderer.invoke(WINDOW_CLOSE),
    getWindowState: () => ipcRenderer.invoke(WINDOW_GET_STATE),
    onWindowStateChange: (
        callback: (state: ElectronBridgeWindowState) => void
    ) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            state: ElectronBridgeWindowState
        ) => callback(state);
        ipcRenderer.on(WINDOW_STATE_CHANGED, handler);
        return () => ipcRenderer.off(WINDOW_STATE_CHANGED, handler);
    },
    saveFileDialog: (
        defaultPath: string,
        filters?: { name: string; extensions: string[] }[]
    ) => ipcRenderer.invoke('save-file-dialog', defaultPath, filters),
    writeFile: (filePath: string, content: string) =>
        ipcRenderer.invoke('write-file', filePath, content),
    setUserAgent: (
        userAgent?: string | null,
        referer?: string | null,
        scopeUrl?: string | null
    ) => ipcRenderer.invoke('set-user-agent', userAgent, referer, scopeUrl),
    ...preloadPlayerApi,
    setMpvPlayerPath: (mpvPlayerPath: string) =>
        ipcRenderer.invoke('SET_MPV_PLAYER_PATH', mpvPlayerPath),
    setVlcPlayerPath: (vlcPlayerPath: string) =>
        ipcRenderer.invoke('SET_VLC_PLAYER_PATH', vlcPlayerPath),
    updateSettings: (settings: Partial<Settings>) =>
        ipcRenderer.invoke('SETTINGS_UPDATE', settings),
    getAiSettings: () => ipcRenderer.invoke('GET_AI_SETTINGS'),
    searchOpenSubtitles: (
        request: OpenSubtitlesSearchRequest
    ): Promise<OpenSubtitlesSearchResult[]> =>
        ipcRenderer.invoke('OPEN_SUBTITLES_SEARCH', request),
    downloadOpenSubtitle: (
        request: OpenSubtitlesDownloadRequest
    ): Promise<OpenSubtitlesDownloadedSubtitle> =>
        ipcRenderer.invoke('OPEN_SUBTITLES_DOWNLOAD', request),
    clearOpenSubtitlesCache: (): Promise<void> =>
        ipcRenderer.invoke('OPEN_SUBTITLES_CLEAR_CACHE'),
    xtreamRequest: (payload: {
        url: string;
        params: Record<string, string>;
        requestId?: string;
        sessionId?: string;
        suppressErrorLog?: boolean;
        accountRef?: string;
    }) => ipcRenderer.invoke('XTREAM_REQUEST', payload),
    stalkerRequest: (payload: StalkerRequestPayload) => ipcRenderer.invoke('STALKER_REQUEST', payload),
    stalkerSearchPage: (payload: StalkerSearchRequestPayload): Promise<StalkerSearchPageResponse> => ipcRenderer.invoke('STALKER_SEARCH_PAGE', payload),
    stalkerCancelRequest: (requestId: string) => ipcRenderer.invoke('STALKER_CANCEL_REQUEST', requestId),
    xtreamCancelSession: (sessionId: string) =>
        ipcRenderer.invoke('XTREAM_CANCEL_SESSION', sessionId),
    xtreamProbeUrl: (url: string, method?: 'GET' | 'HEAD') =>
        ipcRenderer.invoke('XTREAM_PROBE_URL', { url, method }),
    startCredentialTestBatch: (request: CredentialTestBatchStartRequest) =>
        ipcRenderer.invoke(CREDENTIAL_TESTER_IPC.start, request),
    cancelCredentialTestBatch: (batchId: string) =>
        ipcRenderer.invoke(CREDENTIAL_TESTER_IPC.cancel, batchId),
    onCredentialTestProgress: (
        callback: (progress: CredentialTestProgress) => void
    ) => {
        const handler = (
            _event: Electron.IpcRendererEvent,
            progress: CredentialTestProgress
        ) => callback(progress);
        ipcRenderer.on(CREDENTIAL_TESTER_IPC.progress, handler);
        return () => ipcRenderer.off(CREDENTIAL_TESTER_IPC.progress, handler);
    },
    nativePlayerCompositionEnabled: process.argv.includes('--arm-nator-native-composition=1'),
    performanceCaptureEnabled: shouldCapturePerformance,
    reportUiPerformance: (sample: { name: 'dashboard' | 'category' | 'search'; phase?: 'catalogue-read'; startedAt: number; paintedAt: number }) => {
        if (shouldCapturePerformance) ipcRenderer.send('ARM_NATOR_UI_PERFORMANCE', sample);
    },
    // Database operations
    ...preloadDatabaseApi,
};

contextBridge.exposeInMainWorld('electron', wrapElectronApi(electronApi));
