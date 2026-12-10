import {
  and,
  eq,
  inArray,
} from 'drizzle-orm';
import * as schema from '@arm-nator/database/schema';
import {
  GLOBAL_SEARCH_RESULT_SOURCES,
  GlobalSearchContentType,
  GlobalSearchPaginationOptions,
  GlobalSearchResult,
  XtreamGlobalSearchResult,
} from '@arm-nator/shared/interfaces';
import type {
  AppDatabase,
} from '../database.types';
import {
  buildContentSearchFtsMatchQuery,
  normalizeSearchMatchText,
  shouldUseContentSearchFts,
  shouldUseContentTitlePrefixIndex,
} from './content-search.util';
import {
  DEFAULT_PLAYLIST_SEARCH_LIMIT,
  MAX_PLAYLIST_SEARCH_LIMIT,
  MAX_PLAYLIST_SEARCH_CANDIDATE_LIMIT,
  normalizeGlobalSearchPagination,
  paginateScoredResults,
  getGlobalSearchCandidateLimit,
  buildContentMetadataSearchConditions,
  createXtreamMetadataScorer,
  dedupeXtreamCandidatesById,
  selectXtreamGlobalSearchCandidatesWithTitleIndex,
  selectXtreamGlobalSearchCandidatesWithFts,
  selectXtreamPlaylistSearchCandidatesWithFts,
  selectXtreamGlobalSearchCandidatesWithContentScan,
  type ScoredGlobalSearchResult,
  type XtreamMetadataSearchCandidate,
  type XtreamGlobalSearchCandidate,
} from './content-search-candidates';
import {
  selectContentFields,
} from './content-fields';

export async function searchContent(
    db: AppDatabase,
    playlistId: string,
    searchTerm: string,
    types: string[],
    excludeHidden = false,
    options?: GlobalSearchPaginationOptions
) {
    if (!types || types.length === 0 || !normalizeSearchMatchText(searchTerm)) {
        return [];
    }

    const conditions = [
        eq(schema.content.available, true),
        eq(schema.categories.available, true),
        eq(schema.categories.playlistId, playlistId),
        inArray(
            schema.content.type,
            types as Array<'live' | 'movie' | 'series'>
        ),
        ...buildContentMetadataSearchConditions(searchTerm),
    ];

    if (excludeHidden) {
        conditions.push(eq(schema.categories.hidden, false));
    }

    const requestedLimit = Number.isFinite(options?.limit)
        ? Math.min(
              Math.max(Math.trunc(options?.limit ?? 0), 1),
              MAX_PLAYLIST_SEARCH_LIMIT
          )
        : DEFAULT_PLAYLIST_SEARCH_LIMIT;
    const offset = Number.isFinite(options?.offset)
        ? Math.max(Math.trunc(options?.offset ?? 0), 0)
        : 0;
    // Relevance is scored in JavaScript after the FTS/content query. For a
    // paginated request, collect the bounded candidate window before slicing;
    // otherwise page 2 can overlap page 1 when FTS rank differs from the
    // metadata relevance score.
    const candidateLimit = options
        ? MAX_PLAYLIST_SEARCH_CANDIDATE_LIMIT
        : DEFAULT_PLAYLIST_SEARCH_LIMIT;

    let candidates: XtreamMetadataSearchCandidate[];
    if (shouldUseContentSearchFts(searchTerm)) {
        try {
            candidates = await selectXtreamPlaylistSearchCandidatesWithFts(
                db,
                playlistId,
                buildContentSearchFtsMatchQuery(searchTerm),
                types,
                excludeHidden,
                candidateLimit
            );
        } catch {
            candidates = await db
                .select(selectContentFields())
                .from(schema.content)
                .innerJoin(
                    schema.categories,
                    eq(schema.content.categoryId, schema.categories.id)
                )
                .where(and(...conditions))
                .limit(candidateLimit);
        }
    } else {
        candidates = await db
            .select(selectContentFields())
            .from(schema.content)
            .innerJoin(
                schema.categories,
                eq(schema.content.categoryId, schema.categories.id)
            )
            .where(and(...conditions))
            .limit(candidateLimit);
    }

    const scoreCandidate = createXtreamMetadataScorer(searchTerm);
    return candidates
        .map(item => ({ item, score: scoreCandidate(item) }))
        .filter((value): value is typeof value & { score: number } => value.score !== null)
        .sort((left, right) => left.score - right.score)
        .slice(offset, offset + requestedLimit)
        .map(value => value.item);
}

export async function globalSearch(
    db: AppDatabase,
    searchTerm: string,
    types: string[],
    excludeHidden = false,
    _sources?: readonly string[],
    options?: GlobalSearchPaginationOptions
): Promise<GlobalSearchResult[]> {
    if (!types || types.length === 0 || !normalizeSearchMatchText(searchTerm)) {
        return [];
    }

    const pagination = normalizeGlobalSearchPagination(options);
    const candidateLimit = getGlobalSearchCandidateLimit();
    const results: ScoredGlobalSearchResult[] = [];
    const scoreCandidate = createXtreamMetadataScorer(searchTerm);

    {
        let candidates: XtreamGlobalSearchCandidate[];

        if (shouldUseContentTitlePrefixIndex(searchTerm)) {
            const [titleCandidates, metadataCandidates] = await Promise.all([
                selectXtreamGlobalSearchCandidatesWithTitleIndex(
                    db,
                    searchTerm,
                    types,
                    excludeHidden,
                    candidateLimit
                ),
                selectXtreamGlobalSearchCandidatesWithContentScan(
                    db,
                    searchTerm,
                    types,
                    excludeHidden,
                    candidateLimit
                ),
            ]);
            candidates = dedupeXtreamCandidatesById([
                ...titleCandidates,
                ...metadataCandidates,
            ]).slice(0, candidateLimit);
        } else if (shouldUseContentSearchFts(searchTerm)) {
            try {
                candidates = await selectXtreamGlobalSearchCandidatesWithFts(
                    db,
                    buildContentSearchFtsMatchQuery(searchTerm),
                    types,
                    excludeHidden,
                    candidateLimit
                );
            } catch {
                candidates =
                    await selectXtreamGlobalSearchCandidatesWithContentScan(
                        db,
                        searchTerm,
                        types,
                        excludeHidden,
                        candidateLimit
                    );
            }
        } else {
            candidates =
                await selectXtreamGlobalSearchCandidatesWithContentScan(
                    db,
                    searchTerm,
                    types,
                    excludeHidden,
                    candidateLimit
                );
        }

        results.push(
            ...candidates
                .map(
                    (
                        item
                    ): ScoredGlobalSearchResult<XtreamGlobalSearchResult> | null => {
                        const score = scoreCandidate(item);
                        if (score === null) {
                            return null;
                        }

                        return {
                            score,
                            result: {
                                ...item,
                                source_type:
                                    GLOBAL_SEARCH_RESULT_SOURCES.Xtream,
                                content_type:
                                    item.type as GlobalSearchContentType,
                                type: item.type as GlobalSearchContentType,
                            },
                        };
                    }
                )
                .filter(
                    (
                        item
                    ): item is ScoredGlobalSearchResult<XtreamGlobalSearchResult> =>
                        item !== null
                )
        );
    }

    return paginateScoredResults(results, pagination);
}
