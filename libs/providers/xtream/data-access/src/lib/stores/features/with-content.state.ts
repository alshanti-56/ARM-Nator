import {
    XtreamCategory,
    XtreamLiveStream,
    XtreamSerieItem,
    XtreamVodStream,
  appPreferences
} from '@arm-nator/shared/interfaces';
import {
    DbCategoryType,
    XtreamCategoryFromDb,
} from '../../data-sources/xtream-data-source.interface';
import {
    ContentType,
    XtreamCachedContentScope,
    XtreamContentInitBlockReason,
    XtreamContentLoadStateByType,
} from '../../xtream-state';

export const cancelledPlaylistInitializationLockKey = (playlistId: string): string =>
    `xtream-init-cancelled:${playlistId}`;

export const hasCancelledPlaylistInitializationLock = (
    playlistId: string
): boolean => {
    try {
        return (
            appPreferences.getItem(
                cancelledPlaylistInitializationLockKey(playlistId)
            ) === 'true'
        );
    } catch {
        return false;
    }
};

export const setCancelledPlaylistInitializationLock = (playlistId: string): void => {
    try {
        appPreferences.setItem(
            cancelledPlaylistInitializationLockKey(playlistId),
            'true'
        );
    } catch {
        // Ignore storage write failures; runtime state still carries the block.
    }
};

export const clearCancelledPlaylistInitializationLock = (playlistId: string): void => {
    try {
        appPreferences.removeItem(
            cancelledPlaylistInitializationLockKey(playlistId)
        );
    } catch {
        // Ignore storage write failures; retry still clears the in-memory block.
    }
};

/**
 * Content state for managing categories and streams
 */
export interface ContentState {
    liveCategories: (XtreamCategory | XtreamCategoryFromDb)[];
    vodCategories: (XtreamCategory | XtreamCategoryFromDb)[];
    serialCategories: (XtreamCategory | XtreamCategoryFromDb)[];
    liveStreams: XtreamLiveStream[];
    vodStreams: XtreamVodStream[];
    serialStreams: XtreamSerieItem[];
    isLoadingCategories: boolean;
    isLoadingContent: boolean;
    isImporting: boolean;
    contentLoadStateByType: XtreamContentLoadStateByType;
    isCancellingImport: boolean;
    importCount: number;
    importPhase: string | null;
    itemsToImport: number;
    activeImportContentType: ContentType | null;
    activeImportCurrentCount: number;
    activeImportTotalCount: number;
    activeImportSessionId: string | null;
    activeImportOperationIds: string[];
    isContentInitialized: boolean;
    contentInitBlockReason: XtreamContentInitBlockReason | null;
}

/**
 * Initial content state
 */
export const initialContentLoadStateByType: XtreamContentLoadStateByType = {
    live: 'idle',
    vod: 'idle',
    series: 'idle',
};

export const initialContentState: ContentState = {
    liveCategories: [],
    vodCategories: [],
    serialCategories: [],
    liveStreams: [],
    vodStreams: [],
    serialStreams: [],
    isLoadingCategories: false,
    isLoadingContent: false,
    isImporting: false,
    contentLoadStateByType: { ...initialContentLoadStateByType },
    isCancellingImport: false,
    importCount: 0,
    importPhase: null,
    itemsToImport: 0,
    activeImportContentType: null,
    activeImportCurrentCount: 0,
    activeImportTotalCount: 0,
    activeImportSessionId: null,
    activeImportOperationIds: [],
    isContentInitialized: false,
    contentInitBlockReason: null,
};

export const getCachedHydrationKey = (
    playlistId: string,
    scope?: XtreamCachedContentScope | null
): string => `${playlistId}:${scope ?? 'all'}`;

export const toDbCategoryType = (type: ContentType): DbCategoryType => {
    switch (type) {
        case 'live':
            return 'live';
        case 'vod':
            return 'movies';
        case 'series':
            return 'series';
    }
};

export const toCategoryType = (
    type: ContentType
): 'live' | 'vod' | 'series' => type;

export const toStreamType = (
    type: ContentType
): 'live' | 'movie' | 'series' => {
    return type === 'vod' ? 'movie' : type;
};

export const asCachedContent = <T>(content: unknown): T[] =>
    content as T[];
