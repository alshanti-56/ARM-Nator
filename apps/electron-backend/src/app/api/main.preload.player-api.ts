/* eslint-disable max-lines */
import {
    ipcRenderer,
} from 'electron';
import type {
    EmbeddedMpvBounds,
    EmbeddedMpvSession,
    EmbeddedMpvSupport,
    KsPlayerMetalControls,
    KsPlayerMetalSupport,
    PlayerPictureSettings,
    PlayerSubtitleSettings,
    ElectronBridgeApi,
    ExternalPlayerSession,
    ExternalPlayerControlAction,
    PlaybackRequestPolicy,
    PlaybackResourceKind,
    PlayerContentInfo,
    PlaybackNetworkInspection,
    AutoPlaybackPreparationResult,
    PlayerEngineAvailability,
    ResolvedPortalPlayback,
} from '@arm-nator/shared/interfaces';
import {
    KSPLAYER_METAL_CREATE_SESSION,
    KSPLAYER_METAL_DISPOSE_ALL,
    KSPLAYER_METAL_DISPOSE_SESSION,
    KSPLAYER_METAL_GET_SUPPORTED_CONTROLS,
    KSPLAYER_METAL_LOAD_PLAYBACK,
    KSPLAYER_METAL_PREPARE,
    KSPLAYER_METAL_SEEK,
    KSPLAYER_METAL_SET_BOUNDS,
    KSPLAYER_METAL_SET_AUDIO_TRACK,
    KSPLAYER_METAL_SET_SUBTITLE_TRACK,
    KSPLAYER_METAL_SET_SUBTITLE_FILE,
    KSPLAYER_METAL_SET_SUBTITLE_SETTINGS,
    KSPLAYER_METAL_SET_PAUSED,
    KSPLAYER_METAL_SET_SPEED,
    KSPLAYER_METAL_SET_DISPLAY_MODE,
    KSPLAYER_METAL_SET_ASPECT,
    KSPLAYER_METAL_SET_PICTURE,
    KSPLAYER_METAL_SET_VOLUME,
    KSPLAYER_METAL_SUPPORT,
} from '@arm-nator/shared/interfaces';

/** Bridge calls for the players: external players, stream proxies, embedded mpv and KSPlayer. */
export const preloadPlayerApi = {
    openInMpv: (
        url: string,
        title: string,
        thumbnail: string,
        userAgent: string | undefined,
        referer?: string,
        origin?: string,
        contentInfo?: PlayerContentInfo,
        startTime?: number,
        headers?: Record<string, string>,
        subtitleUrl?: string
    ): Promise<ExternalPlayerSession> =>
        ipcRenderer.invoke(
            'OPEN_MPV_PLAYER',
            url,
            title,
            thumbnail,
            userAgent,
            referer,
            origin,
            contentInfo,
            startTime,
            headers,
            subtitleUrl
        ),
    openInVlc: (
        url: string,
        title: string,
        thumbnail: string,
        userAgent: string | undefined,
        referer?: string,
        origin?: string,
        contentInfo?: PlayerContentInfo,
        startTime?: number,
        headers?: Record<string, string>,
        subtitleUrl?: string
    ): Promise<ExternalPlayerSession> =>
        ipcRenderer.invoke(
            'OPEN_VLC_PLAYER',
            url,
            title,
            thumbnail,
            userAgent,
            referer,
            origin,
            contentInfo,
            startTime,
            headers,
            subtitleUrl
        ),
    inspectPlaybackUrl: (
        url: string,
        headers?: Record<string, string>
    ): Promise<PlaybackNetworkInspection> =>
        ipcRenderer.invoke('INSPECT_PLAYBACK_URL', url, headers),
    prepareAutoPlayback: (url: string, headers: Record<string, string> | undefined, isLive: boolean, attemptId: string, policy?: PlaybackRequestPolicy): Promise<AutoPlaybackPreparationResult> =>
        ipcRenderer.invoke('PREPARE_AUTO_PLAYBACK', url, headers, isLive, attemptId, policy),
    cancelAutoPlaybackPreparation: (attemptId: string): Promise<void> =>
        ipcRenderer.invoke('CANCEL_AUTO_PLAYBACK_PREPARATION', attemptId),
    releaseAutoPlaybackSession: (sessionId: string): Promise<void> =>
        ipcRenderer.invoke('RELEASE_AUTO_PLAYBACK_SESSION', sessionId),
    recordAutomaticPlaybackDecision: (decision: { sourceUrl: string; sessionId?: string; engine: string; reason: string }): Promise<void> =>
        ipcRenderer.invoke('RECORD_AUTOMATIC_PLAYBACK_DECISION', decision),
    createHlsProxySession: (url: string, headers?: Record<string, string>, policy?: PlaybackRequestPolicy) =>
        ipcRenderer.invoke('CREATE_HLS_PROXY_SESSION', url, headers, policy),
    releaseHlsProxySession: (sessionId: string) =>
        ipcRenderer.invoke('RELEASE_HLS_PROXY_SESSION', sessionId),
    createProgressiveVodProxySession: (url: string, headers?: Record<string, string>, policy?: PlaybackRequestPolicy) =>
        ipcRenderer.invoke('CREATE_PROGRESSIVE_VOD_PROXY_SESSION', url, headers, policy),
    releaseProgressiveVodProxySession: (sessionId: string) =>
        ipcRenderer.invoke('RELEASE_PROGRESSIVE_VOD_PROXY_SESSION', sessionId),
    createMpegTsProxySession: (url: string, headers?: Record<string, string>, isLive?: boolean, policy?: PlaybackRequestPolicy) =>
        ipcRenderer.invoke('CREATE_MPEGTS_PROXY_SESSION', url, headers, isLive, policy),
    releaseMpegTsProxySession: (sessionId: string) =>
        ipcRenderer.invoke('RELEASE_MPEGTS_PROXY_SESSION', sessionId),
    createDashProxySession: (url: string, headers?: Record<string, string>, policy?: PlaybackRequestPolicy) =>
        ipcRenderer.invoke('CREATE_DASH_PROXY_SESSION', url, headers, policy),
    registerDashProxyResource: (sessionId: string, targetUrl: string, resourceKind?: PlaybackResourceKind) =>
        ipcRenderer.invoke('REGISTER_DASH_PROXY_RESOURCE', sessionId, targetUrl, resourceKind),
    registerDashProxyLicense: (sessionId: string, licenseUrl: string, licenseHeaders?: Record<string, string>) =>
        ipcRenderer.invoke('REGISTER_DASH_PROXY_LICENSE', sessionId, licenseUrl, licenseHeaders),
    releaseDashProxySession: (sessionId: string) =>
        ipcRenderer.invoke('RELEASE_DASH_PROXY_SESSION', sessionId),
    getPlaybackRecoveryAvailability: (accountRef: string) =>
        ipcRenderer.invoke('GET_PLAYBACK_RECOVERY_AVAILABILITY', accountRef),
    clearPlaybackAccountProfile: (accountRef: string) =>
        ipcRenderer.invoke('CLEAR_PLAYBACK_ACCOUNT_PROFILE', accountRef),
    getPlayerEngineAvailability: (): Promise<PlayerEngineAvailability[]> =>
        ipcRenderer.invoke('GET_PLAYER_ENGINE_AVAILABILITY'),
    closeExternalPlayerSession: (sessionId: string) =>
        ipcRenderer.invoke('CLOSE_EXTERNAL_PLAYER_SESSION', sessionId),
    controlExternalPlayerSession: (
        sessionId: string,
        action: ExternalPlayerControlAction,
        value?: number
    ) =>
        ipcRenderer.invoke(
            'CONTROL_EXTERNAL_PLAYER_SESSION',
            sessionId,
            action,
            value
        ),
    getEmbeddedMpvSupport: (): Promise<EmbeddedMpvSupport> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SUPPORT'),
    prepareEmbeddedMpv: (): Promise<EmbeddedMpvSupport> =>
        ipcRenderer.invoke('EMBEDDED_MPV_PREPARE'),
    createEmbeddedMpvSession: (
        bounds: EmbeddedMpvBounds,
        title?: string,
        initialVolume?: number
    ): Promise<EmbeddedMpvSession> =>
        ipcRenderer.invoke(
            'EMBEDDED_MPV_CREATE_SESSION',
            bounds,
            title,
            initialVolume
        ),
    loadEmbeddedMpvPlayback: (
        sessionId: string,
        playback: ResolvedPortalPlayback
    ): Promise<void> =>
        ipcRenderer.invoke('EMBEDDED_MPV_LOAD_PLAYBACK', sessionId, playback),
    setEmbeddedMpvBounds: (
        sessionId: string,
        bounds: EmbeddedMpvBounds
    ): Promise<void> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SET_BOUNDS', sessionId, bounds),
    setEmbeddedMpvPaused: (
        sessionId: string,
        paused: boolean
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SET_PAUSED', sessionId, paused),
    seekEmbeddedMpv: (
        sessionId: string,
        seconds: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SEEK', sessionId, seconds),
    setEmbeddedMpvVolume: (
        sessionId: string,
        volume: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SET_VOLUME', sessionId, volume),
    setEmbeddedMpvAudioTrack: (
        sessionId: string,
        trackId: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SET_AUDIO_TRACK', sessionId, trackId),
    setEmbeddedMpvSubtitleTrack: (
        sessionId: string,
        trackId: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(
            'EMBEDDED_MPV_SET_SUBTITLE_TRACK',
            sessionId,
            trackId
        ),
    setEmbeddedMpvSubtitleFile: (
        sessionId: string,
        filePath: string
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(
            'EMBEDDED_MPV_SET_SUBTITLE_FILE',
            sessionId,
            filePath
        ),
    setEmbeddedMpvSubtitleSettings: (
        sessionId: string,
        settings: PlayerSubtitleSettings
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(
            'EMBEDDED_MPV_SET_SUBTITLE_SETTINGS',
            sessionId,
            settings
        ),
    setEmbeddedMpvSpeed: (
        sessionId: string,
        speed: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SET_SPEED', sessionId, speed),
    setEmbeddedMpvAspect: (
        sessionId: string,
        aspect: string
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SET_ASPECT', sessionId, aspect),
    setEmbeddedMpvPicture: (
        sessionId: string,
        picture: PlayerPictureSettings
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke('EMBEDDED_MPV_SET_PICTURE', sessionId, picture),
    disposeEmbeddedMpvSession: (
        sessionId: string
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke('EMBEDDED_MPV_DISPOSE_SESSION', sessionId),
    getKsPlayerMetalSupport: (): Promise<KsPlayerMetalSupport> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SUPPORT),
    prepareKsPlayerMetal: (): Promise<KsPlayerMetalSupport> =>
        ipcRenderer.invoke(KSPLAYER_METAL_PREPARE),
    createKsPlayerMetalSession: (
        bounds: EmbeddedMpvBounds,
        title?: string,
        initialVolume?: number
    ): Promise<EmbeddedMpvSession> =>
        ipcRenderer.invoke(
            KSPLAYER_METAL_CREATE_SESSION,
            bounds,
            title,
            initialVolume
        ),
    loadKsPlayerMetalPlayback: (
        sessionId: string,
        playback: ResolvedPortalPlayback
    ): Promise<void> =>
        ipcRenderer.invoke(KSPLAYER_METAL_LOAD_PLAYBACK, sessionId, playback),
    setKsPlayerMetalBounds: (
        sessionId: string,
        bounds: EmbeddedMpvBounds
    ): Promise<void> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_BOUNDS, sessionId, bounds),
    setKsPlayerMetalPaused: (
        sessionId: string,
        paused: boolean
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_PAUSED, sessionId, paused),
    seekKsPlayerMetal: (
        sessionId: string,
        seconds: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SEEK, sessionId, seconds),
    setKsPlayerMetalVolume: (
        sessionId: string,
        volume: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_VOLUME, sessionId, volume),
    setKsPlayerMetalAudioTrack: (
        sessionId: string,
        trackId: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_AUDIO_TRACK, sessionId, trackId),
    setKsPlayerMetalSubtitleTrack: (
        sessionId: string,
        trackId: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_SUBTITLE_TRACK, sessionId, trackId),
    setKsPlayerMetalSubtitleFile: (
        sessionId: string,
        filePath: string
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_SUBTITLE_FILE, sessionId, filePath),
    setKsPlayerMetalSubtitleSettings: (
        sessionId: string,
        settings: PlayerSubtitleSettings
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_SUBTITLE_SETTINGS, sessionId, settings),
    setKsPlayerMetalSpeed: (
        sessionId: string,
        speed: number
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_SPEED, sessionId, speed),
    setKsPlayerMetalDisplayMode: (
        sessionId: string,
        mode: string
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_DISPLAY_MODE, sessionId, mode),
    setKsPlayerMetalAspect: (
        sessionId: string,
        aspect: string
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_ASPECT, sessionId, aspect),
    setKsPlayerMetalPicture: (
        sessionId: string,
        picture: PlayerPictureSettings
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_SET_PICTURE, sessionId, picture),
    getKsPlayerMetalSupportedControls: (
        sessionId?: string
    ): Promise<KsPlayerMetalControls> =>
        sessionId
            ? ipcRenderer.invoke(KSPLAYER_METAL_GET_SUPPORTED_CONTROLS, sessionId)
            : ipcRenderer.invoke(KSPLAYER_METAL_GET_SUPPORTED_CONTROLS),
    disposeKsPlayerMetalSession: (
        sessionId: string
    ): Promise<EmbeddedMpvSession | null> =>
        ipcRenderer.invoke(KSPLAYER_METAL_DISPOSE_SESSION, sessionId),
    disposeAllKsPlayerMetal: (): Promise<void> =>
        ipcRenderer.invoke(KSPLAYER_METAL_DISPOSE_ALL),
} satisfies Partial<ElectronBridgeApi>;
