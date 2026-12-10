import type {
  ViewingItem,
  ViewingStateUpdate,
  CatalogueItemIdentity,
  TitleTrackPreferences,
} from '@arm-nator/shared/interfaces';
import {
  reconcileViewingHistoryItem,
  getViewingHistory,
  saveViewingItemProgress,
  readViewingResume,
  getViewingTitlePreferences,
  saveViewingTitlePreferences,
} from '../database/operations/viewing-state.operations';
import type {
  DbWorkerRequestMessage,
} from './database-worker.types';
import {
  addFavorite,
  getAllGlobalFavorites,
  getFavorites,
  getGlobalFavorites,
  isFavorite,
  removeFavorite,
  reorderGlobalFavorites,
} from '../database/operations/favorites.operations';
import {
  clearAllPlaybackPositions,
  clearPlaybackPosition,
  getAllPlaybackPositions,
  getPlaybackPosition,
  getRecentPlaybackPositions,
  getSeriesPlaybackPositions,
  savePlaybackPosition,
} from '../database/operations/playback-position.operations';
import {
  addRecentItem,
  clearPlaylistRecentItems,
  clearRecentlyViewed,
  getRecentItems,
  getRecentlyViewed,
  removeRecentItem,
  removeRecentItemsBatch,
} from '../database/operations/recently-viewed.operations';
import type {
  AppDatabase,
} from '../database/database.types';
import {
  UNHANDLED_DB_REQUEST,
} from './database-worker-unhandled';

/** The viewer's own data: favourites, recently viewed, viewing history and watch positions. Returns UNHANDLED_DB_REQUEST for any other operation. */
export async function handleUserDataRequest(
    db: AppDatabase,
    message: DbWorkerRequestMessage
): Promise<unknown> {
    switch (message.operation) {
        case 'DB_ADD_FAVORITE': {
            const payload = message.payload as {
                contentId: number;
                playlistId: string;
                backdropUrl?: string;
            };
            return addFavorite(db, payload.contentId, payload.playlistId, {
                backdropUrl: payload.backdropUrl,
            });
        }

        case 'DB_REMOVE_FAVORITE': {
            const payload = message.payload as {
                contentId: number;
                playlistId: string;
            };
            return removeFavorite(db, payload.contentId, payload.playlistId);
        }

        case 'DB_IS_FAVORITE': {
            const payload = message.payload as {
                contentId: number;
                playlistId: string;
            };
            return isFavorite(db, payload.contentId, payload.playlistId);
        }

        case 'DB_GET_FAVORITES': {
            const payload = message.payload as { playlistId: string };
            return getFavorites(db, payload.playlistId);
        }

        case 'DB_GET_GLOBAL_FAVORITES':
            return getGlobalFavorites(db);

        case 'DB_GET_ALL_GLOBAL_FAVORITES':
            return getAllGlobalFavorites(db);

        case 'DB_REORDER_GLOBAL_FAVORITES': {
            const payload = message.payload as {
                updates: {
                    content_id: number;
                    playlist_id: string;
                    position: number;
                }[];
            };
            return reorderGlobalFavorites(db, payload.updates);
        }

        case 'DB_GET_RECENTLY_VIEWED':
            return getRecentlyViewed(db);

        case 'DB_CLEAR_RECENTLY_VIEWED':
            return clearRecentlyViewed(db);

        case 'DB_GET_RECENT_ITEMS': {
            const payload = message.payload as { playlistId: string };
            return getRecentItems(db, payload.playlistId);
        }

        case 'DB_ADD_RECENT_ITEM': {
            const payload = message.payload as {
                contentId: number;
                playlistId: string;
                backdropUrl?: string;
            };
            return addRecentItem(db, payload.contentId, payload.playlistId, {
                backdropUrl: payload.backdropUrl,
            });
        }

        case 'DB_CLEAR_PLAYLIST_RECENT_ITEMS': {
            const payload = message.payload as { playlistId: string };
            return clearPlaylistRecentItems(db, payload.playlistId);
        }

        case 'DB_REMOVE_RECENT_ITEM': {
            const payload = message.payload as {
                contentId: number;
                playlistId: string;
            };
            return removeRecentItem(db, payload.contentId, payload.playlistId);
        }

        case 'DB_REMOVE_RECENT_ITEMS_BATCH': {
            const payload = message.payload as {
                items: { contentId: number; playlistId: string }[];
            };
            return removeRecentItemsBatch(db, payload.items);
        }

        case 'DB_RECONCILE_VIEWING_ITEM': {
            const item = message.payload as ViewingItem;
            const alias = reconcileViewingHistoryItem(db, item);
            return { identityKey: alias.identityKey, workId: alias.workId };
        }
        case 'DB_GET_TITLE_PREFERENCES': return getViewingTitlePreferences(db, message.payload as ViewingItem);
        case 'DB_SAVE_TITLE_PREFERENCES': {
            const payload = message.payload as { item: ViewingItem; patch: TitleTrackPreferences; confirmedAt: number };
            return saveViewingTitlePreferences(db, payload.item, payload.patch, payload.confirmedAt);
        }
        case 'DB_SAVE_VIEWING_STATE': return saveViewingItemProgress(db, message.payload as ViewingStateUpdate);
        case 'DB_GET_VIEWING_HISTORY': return getViewingHistory(db, (message.payload as { playlistId?: string }).playlistId);
        case 'DB_GET_VIEWING_RESUME': {
            const payload = message.payload as { identity: CatalogueItemIdentity; actualDuration?: number };
            return readViewingResume(db, payload.identity, payload.actualDuration);
        }
        case 'DB_SAVE_PLAYBACK_POSITION': {
            const payload = message.payload as {
                playlistId: string;
                data: {
                    contentXtreamId: number;
                    contentType: 'vod' | 'episode';
                    seriesXtreamId?: number;
                    seasonNumber?: number;
                    episodeNumber?: number;
                    positionSeconds: number;
                    durationSeconds?: number;
                    confirmedAt?: number;
                    playlistType?:
                        | 'xtream';
                };
            };
            return savePlaybackPosition(db, payload.playlistId, payload.data);
        }

        case 'DB_GET_PLAYBACK_POSITION': {
            const payload = message.payload as {
                playlistId: string;
                contentXtreamId: number;
                contentType: 'vod' | 'episode';
            };
            return getPlaybackPosition(
                db,
                payload.playlistId,
                payload.contentXtreamId,
                payload.contentType
            );
        }

        case 'DB_GET_SERIES_PLAYBACK_POSITIONS': {
            const payload = message.payload as {
                playlistId: string;
                seriesXtreamId: number;
            };
            return getSeriesPlaybackPositions(
                db,
                payload.playlistId,
                payload.seriesXtreamId
            );
        }

        case 'DB_GET_RECENT_PLAYBACK_POSITIONS': {
            const payload = message.payload as {
                playlistId: string;
                limit?: number;
            };
            return getRecentPlaybackPositions(
                db,
                payload.playlistId,
                payload.limit
            );
        }

        case 'DB_GET_ALL_PLAYBACK_POSITIONS': {
            const payload = message.payload as { playlistId: string };
            return getAllPlaybackPositions(db, payload.playlistId);
        }

        case 'DB_CLEAR_ALL_PLAYBACK_POSITIONS': {
            const payload = message.payload as { playlistId: string };
            return clearAllPlaybackPositions(db, payload.playlistId);
        }

        case 'DB_CLEAR_PLAYBACK_POSITION': {
            const payload = message.payload as {
                playlistId: string;
                contentXtreamId: number;
                contentType: 'vod' | 'episode';
            };
            return clearPlaybackPosition(
                db,
                payload.playlistId,
                payload.contentXtreamId,
                payload.contentType
            );
        }
    }
    return UNHANDLED_DB_REQUEST;
}
