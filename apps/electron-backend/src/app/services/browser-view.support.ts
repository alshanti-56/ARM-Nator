import type {
    BrowserViewBounds,
    BrowserViewDisplayMode,
    BrowserViewMode,
} from '@arm-nator/shared/interfaces';
import type { BrowserSurface } from './browser-guest-registry';

export const BROWSER_PARTITION = 'persist:arm-nator-browser';
export const DEFAULT_BROWSER_URL = 'https://duckduckgo.com/';
export const DEFAULT_YOUTUBE_URL = 'https://www.youtube.com/';
export const MINI_PLAYER_MAX_WIDTH = 420;
export const MINI_PLAYER_MIN_WIDTH = 280;
export const MINI_PLAYER_MARGIN = 24;
export const MINI_PLAYER_CONTROL_HEIGHT = 36;
export const YOUTUBE_MINI_PLAYER_CSS = `
    html, body {
        background: #000 !important;
        overflow: hidden !important;
    }
    #masthead-container,
    ytd-masthead,
    #guide,
    tp-yt-app-drawer,
    #below,
    #secondary,
    #comments,
    #chat,
    ytd-watch-metadata,
    ytd-live-chat-frame,
    #player-ads,
    ytd-ad-slot-renderer {
        display: none !important;
    }
    ytd-watch-flexy,
    #page-manager,
    #content,
    #columns,
    #primary,
    #player,
    #player-container-outer,
    #movie_player {
        width: 100% !important;
        height: 100% !important;
        max-width: none !important;
        margin: 0 !important;
        padding: 0 !important;
    }
    #player,
    #player-container-outer,
    #movie_player {
        display: block !important;
    }
    #movie_player {
        position: fixed !important;
        inset: 0 !important;
        z-index: 999999 !important;
    }
`;

export function isYouTubeHost(hostname: string): boolean {
    const host = hostname.toLowerCase();
    return (
        host === 'youtube.com' ||
        host.endsWith('.youtube.com') ||
        host === 'youtu.be' ||
        host.endsWith('.youtu.be')
    );
}

export function isYouTubeAuthenticationHost(hostname: string): boolean {
    return hostname.toLowerCase() === 'accounts.google.com';
}

export function normalizeUrl(value: string, mode: BrowserViewMode): string {
    const candidate = value.trim();
    const withProtocol = /^[a-z][a-z\d+.-]*:/i.test(candidate)
        ? candidate
        : `https://${candidate}`;
    const parsed = new URL(withProtocol);

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only HTTP and HTTPS pages can be opened here.');
    }

    if (
        mode === 'youtube' &&
        !isYouTubeHost(parsed.hostname) &&
        !isYouTubeAuthenticationHost(parsed.hostname)
    ) {
        throw new Error(
            'YouTube mode only allows YouTube pages and Google sign-in.'
        );
    }

    return parsed.toString();
}

export function clampBounds(bounds: BrowserViewBounds): BrowserViewBounds {
    return {
        x: Math.max(0, Math.round(bounds.x)),
        y: Math.max(0, Math.round(bounds.y)),
        width: Math.max(1, Math.round(bounds.width)),
        height: Math.max(1, Math.round(bounds.height)),
    };
}

export interface ManagedBrowserView {
    readonly mode: BrowserViewMode;
    readonly owner: Electron.BrowserWindow;
    readonly view: BrowserSurface;
    bounds: BrowserViewBounds;
    displayMode: BrowserViewDisplayMode;
    isFullscreen: boolean;
    error: string;
    isParked: boolean;
    miniPlayerCssKey?: string;
    parkingPromise?: Promise<void>;
    wasMutedBeforeParking?: boolean;
    wasPlayingBeforeParking?: boolean;
    ownsWindowFullscreen?: boolean;
    preFullscreenBounds?: BrowserViewBounds;
    fullscreenCssKey?: string;
}
