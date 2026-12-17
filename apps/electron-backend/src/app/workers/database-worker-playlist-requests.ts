import type {
  DbWorkerRequestMessage,
} from './database-worker.types';
import {
  createPlaylist,
  getAppPlaylistMetas,
  getAppPlaylists,
  getAppState,
  getAppStateByPrefix,
  deleteAppState,
  getPlaylist,
  setAppState,
  updatePlaylist,
  upsertAppPlaylists,
} from '../database/operations/playlist.operations';
import {
  matchTitles,
} from '../database/operations/title-match.operations';
import {
  clearTmdbMetadata,
  getTmdbCacheStats,
  getTmdbMetadata,
  setTmdbMetadata,
} from '../database/operations/tmdb.operations';
import type {
  AppDatabase,
} from '../database/database.types';
import {
  UNHANDLED_DB_REQUEST,
} from './database-worker-unhandled';

/** Playlist records, app state and the TMDB metadata cache. Returns UNHANDLED_DB_REQUEST for any other operation. */
export async function handlePlaylistRequest(
    db: AppDatabase,
    message: DbWorkerRequestMessage
): Promise<unknown> {
    switch (message.operation) {
        case 'DB_CREATE_PLAYLIST': {
            return createPlaylist(
                db,
                message.payload as {
                    id: string;
                    name: string;
                    serverUrl?: string;
                    username?: string;
                    password?: string;
                    macAddress?: string;
                    url?: string;
                    type: string;
                }
            );
        }

        case 'DB_UPSERT_APP_PLAYLISTS': {
            return upsertAppPlaylists(
                db,
                message.payload as Record<string, unknown>[]
            );
        }

        case 'DB_GET_APP_PLAYLISTS':
            return getAppPlaylists(db);

        case 'DB_GET_APP_PLAYLIST_METAS':
            return getAppPlaylistMetas(db);

        case 'DB_GET_PLAYLIST': {
            const payload = message.payload as { playlistId: string };
            return getPlaylist(db, payload.playlistId);
        }

        case 'DB_UPDATE_PLAYLIST': {
            const payload = message.payload as {
                playlistId: string;
                updates: {
                    name?: string;
                    username?: string;
                    password?: string;
                    serverUrl?: string;
                    lastUpdated?: string;
                };
            };
            return updatePlaylist(db, payload.playlistId, payload.updates);
        }

        case 'DB_GET_APP_STATE': {
            const payload = message.payload as { key: string };
            return getAppState(db, payload.key);
        }

        case 'DB_GET_APP_STATE_PREFIX': {
            const payload = message.payload as { prefix: string };
            return getAppStateByPrefix(db, payload.prefix);
        }

        case 'DB_DELETE_APP_STATE': {
            const payload = message.payload as { key: string };
            return deleteAppState(db, payload.key);
        }

        case 'DB_SET_APP_STATE': {
            const payload = message.payload as { key: string; value: string };
            return setAppState(db, payload.key, payload.value);
        }

        case 'DB_GET_TMDB_METADATA': {
            const payload = message.payload as {
                mediaType: 'movie' | 'tv';
                lookupKey: string;
                language: string;
            };
            return getTmdbMetadata(
                db,
                payload.mediaType,
                payload.lookupKey,
                payload.language
            );
        }

        case 'DB_SET_TMDB_METADATA': {
            const payload = message.payload as {
                entry: Parameters<typeof setTmdbMetadata>[1];
            };
            return setTmdbMetadata(db, payload.entry);
        }

        case 'DB_GET_TMDB_CACHE_STATS':
            return getTmdbCacheStats(db);

        case 'DB_CLEAR_TMDB_METADATA':
            return clearTmdbMetadata(db);

        case 'DB_MATCH_TITLES': {
            const payload = message.payload as { titles: string[] };
            return matchTitles(db, payload.titles);
        }
    }
    return UNHANDLED_DB_REQUEST;
}
