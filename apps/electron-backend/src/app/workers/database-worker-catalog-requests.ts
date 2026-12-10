import {
  getSourcePlaybackCandidates,
} from '../database/operations/source-playback.operations';
import type {
  SourceCandidateQuery,
} from '@arm-nator/shared/interfaces';
import {
  readSourcePlaybackEvidence,
  saveSourcePlaybackEvidence,
  saveSourcePlaybackAccount,
} from '../database/operations/source-playback.operations';
import type {
  SourceAccountSnapshot,
} from '@arm-nator/shared/interfaces';
import type {
  GlobalSearchPaginationOptions,
  XtreamContentMetadata,
  XtreamMetadataEnrichmentState,
} from '@arm-nator/shared/interfaces';
import type {
  DbWorkerRequestMessage,
} from './database-worker.types';
import {
  getAllCategories,
  getCategories,
  hasCategories,
  saveCategories,
  updateCategoryVisibility,
} from '../database/operations/category.operations';
import {
  clearXtreamImportCache,
  getContent,
  getContentByXtreamId,
  getGlobalRecentlyAdded,
  hasContent,
  searchContent,
} from '../database/operations/content.operations';
import {
  setContentBackdropIfMissing,
} from '../database/operations/content-backdrop.operations';
import {
  updateXtreamContentMetadata,
} from '../database/operations/content-metadata.operations';
import type {
  AppDatabase,
} from '../database/database.types';
import {
  UNHANDLED_DB_REQUEST,
} from './database-worker-unhandled';

/** Catalogue reads and writes that finish in one step: categories, content lookups, search and stream-source evidence. Returns UNHANDLED_DB_REQUEST for any other operation. */
export async function handleCatalogRequest(
    db: AppDatabase,
    message: DbWorkerRequestMessage
): Promise<unknown> {
    switch (message.operation) {
        case 'DB_GET_SOURCE_PLAYBACK_CANDIDATES': return getSourcePlaybackCandidates(db,message.payload as SourceCandidateQuery);
        case 'DB_GET_SOURCE_PLAYBACK_EVIDENCE': return readSourcePlaybackEvidence(db,(message.payload as {sourceIds:unknown}).sourceIds);
        case 'DB_SAVE_SOURCE_PLAYBACK_EVIDENCE': return saveSourcePlaybackEvidence(db,message.payload);
        case 'DB_SAVE_SOURCE_PLAYBACK_ACCOUNT': {const p=message.payload as {sourceId:string;revision:string;account:SourceAccountSnapshot};return saveSourcePlaybackAccount(db,p.sourceId,p.revision,p.account);}

        case 'DB_HAS_CATEGORIES': {
            const payload = message.payload as {
                playlistId: string;
                type: 'live' | 'movies' | 'series';
            };
            return hasCategories(db, payload.playlistId, payload.type);
        }

        case 'DB_GET_CATEGORIES': {
            const payload = message.payload as {
                playlistId: string;
                type: 'live' | 'movies' | 'series';
            };
            return getCategories(db, payload.playlistId, payload.type);
        }

        case 'DB_SAVE_CATEGORIES': {
            const payload = message.payload as {
                playlistId: string;
                categories: Array<{
                    category_name: string;
                    category_id: string | number;
                }>;
                type: 'live' | 'movies' | 'series';
                hiddenCategoryXtreamIds?: number[];
            };
            return saveCategories(
                db,
                payload.playlistId,
                payload.categories,
                payload.type,
                payload.hiddenCategoryXtreamIds
            );
        }

        case 'DB_GET_ALL_CATEGORIES': {
            const payload = message.payload as {
                playlistId: string;
                type: 'live' | 'movies' | 'series';
            };
            return getAllCategories(db, payload.playlistId, payload.type);
        }

        case 'DB_UPDATE_CATEGORY_VISIBILITY': {
            const payload = message.payload as {
                categoryIds: number[];
                hidden: boolean;
            };
            return updateCategoryVisibility(
                db,
                payload.categoryIds,
                payload.hidden
            );
        }

        case 'DB_HAS_CONTENT': {
            const payload = message.payload as {
                playlistId: string;
                type: 'live' | 'movie' | 'series';
            };
            return hasContent(db, payload.playlistId, payload.type);
        }

        case 'DB_GET_CONTENT': {
            const payload = message.payload as {
                playlistId: string;
                type: 'live' | 'movie' | 'series';
            };
            return getContent(db, payload.playlistId, payload.type);
        }

        case 'DB_GET_CONTENT_SERIALIZED': {
            const payload = message.payload as { playlistId: string; type: 'live' | 'movie' | 'series' };
            return JSON.stringify(await getContent(db, payload.playlistId, payload.type));
        }

        case 'DB_GET_GLOBAL_RECENTLY_ADDED': {
            const payload = message.payload as {
                kind?: 'all' | 'vod' | 'series';
                limit?: number;
                playlistType?: 'xtream';
            };
            return getGlobalRecentlyAdded(
                db,
                payload.kind,
                payload.limit,
                payload.playlistType
            );
        }

        case 'DB_CLEAR_XTREAM_IMPORT_CACHE': {
            const payload = message.payload as {
                playlistId: string;
                type: 'live' | 'movie' | 'series';
            };

            return clearXtreamImportCache(db, payload.playlistId, payload.type);
        }

        case 'DB_GET_CONTENT_BY_XTREAM_ID': {
            const payload = message.payload as {
                xtreamId: number;
                playlistId: string;
                contentType?: 'live' | 'movie' | 'series';
            };
            return getContentByXtreamId(
                db,
                payload.xtreamId,
                payload.playlistId,
                payload.contentType
            );
        }

        case 'DB_SET_CONTENT_BACKDROP_IF_MISSING': {
            const payload = message.payload as {
                contentId: number;
                backdropUrl?: string;
            };
            return setContentBackdropIfMissing(
                db,
                payload.contentId,
                payload.backdropUrl
            );
        }

        case 'DB_UPDATE_XTREAM_CONTENT_METADATA': {
            const payload = message.payload as {
                contentId: number;
                metadata: XtreamContentMetadata;
                enrichment?: XtreamMetadataEnrichmentState;
            };
            return updateXtreamContentMetadata(
                db,
                payload.contentId,
                payload.metadata,
                payload.enrichment
            );
        }

        case 'DB_SEARCH_CONTENT': {
            const payload = message.payload as {
                playlistId: string;
                searchTerm: string;
                types: string[];
                excludeHidden?: boolean;
                options?: GlobalSearchPaginationOptions;
            };
            return searchContent(
                db,
                payload.playlistId,
                payload.searchTerm,
                payload.types,
                payload.excludeHidden,
                payload.options
            );
        }
    }
    return UNHANDLED_DB_REQUEST;
}
