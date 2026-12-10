import type {
  GlobalSearchResult,
} from '@arm-nator/shared/interfaces';

export interface XCategoryFromDb {
    id: number;
    name: string;
    playlist_id: string;
    type: 'movies' | 'live' | 'series';
    xtream_id: number;
    hidden: boolean;
}

export interface XtreamContent {
    id: number;
    category_id: number;
    title: string;
    rating: string;
    genre?: string | null;
    releaseDate?: string | null;
    country?: string | null;
    director?: string | null;
    cast?: string | null;
    description?: string | null;
    metadata_status?: 'complete' | 'failed' | null;
    metadata_attempted_at?: string | null;
    metadata_retry_after?: string | null;
    added: string;
    poster_url: string;
    backdrop_url?: string | null;
    direct_source?: string | null;
    xtream_id: number;
    type: string;
    added_at?: string;
    viewed_at?: string;
    position?: number | null;
}

export interface XtreamPlaylist {
    id: string;
    name: string;
    serverUrl: string;
    username: string;
    password: string;
    type: string;
}

export type XtreamDatabasePlaylistUpdate = {
    name?: string;
    username?: string;
    password?: string;
    serverUrl?: string;
    lastUpdated?: string;
};

export type XtreamContentStream =
    | {
          category_id: string | number;
          rating?: string | number;
          rating_imdb?: string;
          last_modified?: string;
          added?: string;
          stream_icon?: string;
          poster?: string;
          cover?: string;
          name?: string;
          title?: string;
          direct_source?: string;
          series_id?: string | number;
          stream_id?: string | number;
      }
    | Record<string, unknown>;

export type { GlobalSearchResult };

export interface GlobalRecentItem extends XtreamContent {
    playlist_id: string;
    playlist_name: string;
    viewed_at: string;
}

export interface GlobalFavoriteItem extends XtreamContent {
    playlist_id: string;
    playlist_name: string;
    added_at: string;
}

export interface DbOperationEvent {
    operationId?: string;
    operation: string;
    playlistId?: string;
    status: 'started' | 'progress' | 'completed' | 'cancelled' | 'error';
    phase?: string;
    current?: number;
    total?: number;
    increment?: number;
    error?: string;
}

export interface DbOperationOptions {
    operationId?: string;
    onEvent?: (event: DbOperationEvent) => void;
}

export type XtreamImportStatus =
    | 'idle'
    | 'importing'
    | 'completed'
    | 'cancelled'
    | 'failed';

export function isDbAbortError(error: unknown): boolean {
    return error instanceof Error && error.name === 'AbortError';
}

export type GlobalRecentlyAddedKind = 'all' | 'vod' | 'series';

export type GlobalRecentlyAddedPlaylistType =
    | 'xtream';

export interface GlobalRecentlyAddedItem extends XtreamContent {
    playlist_id: string;
    playlist_name: string;
    added_at: string;
}
