import {
  and,
  eq,
  inArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import * as schema from '@arm-nator/database/schema';
import {
  GlobalSearchPaginationOptions,
  GlobalSearchResult,
  catalogSearchText,
} from '@arm-nator/shared/interfaces';
import type {
  AppDatabase,
} from '../database.types';
import {
  buildGlobPrefixPatterns,
  buildLikePatterns,
  getSqlSearchTokenGroups,
  isShortSearchTokenGroup,
  createSearchTextScorer,
} from './content-search.util';
import {
  selectContentFields,
} from './content-fields';

export const DEFAULT_GLOBAL_SEARCH_LIMIT = 50;
export const MAX_GLOBAL_SEARCH_LIMIT = 500;
export const MAX_GLOBAL_SEARCH_CANDIDATE_LIMIT = 5000;
export const DEFAULT_PLAYLIST_SEARCH_LIMIT = 50;
export const MAX_PLAYLIST_SEARCH_LIMIT = 500;
export const MAX_PLAYLIST_SEARCH_CANDIDATE_LIMIT = 5000;

export interface NormalizedGlobalSearchPagination {
    limit: number;
    offset: number;
}

export interface ScoredGlobalSearchResult<
    T extends GlobalSearchResult = GlobalSearchResult,
> {
    result: T;
    score: number;
}

export interface XtreamMetadataSearchCandidate {
    title: string;
    rating: string | null;
    genre: string | null;
    releaseDate: string | null;
    country: string | null;
    director: string | null;
    cast: string | null;
    description: string | null;
}

export interface XtreamGlobalSearchCandidate extends XtreamMetadataSearchCandidate {
    id: number;
    category_id: number;
    category_name: string | null;
    added: string | null;
    poster_url: string | null;
    direct_source: string | null;
    xtream_id: number;
    type: string;
    playlist_id: string;
    playlist_name: string;
}


export function normalizeSearchText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

export function normalizeGlobalSearchPagination(
    options?: GlobalSearchPaginationOptions | number
): NormalizedGlobalSearchPagination {
    const limitValue = typeof options === 'number' ? options : options?.limit;
    const offsetValue = typeof options === 'number' ? 0 : options?.offset;
    const limit = Number.isFinite(limitValue)
        ? Math.min(
              Math.max(Math.trunc(Number(limitValue)), 1),
              MAX_GLOBAL_SEARCH_LIMIT
          )
        : DEFAULT_GLOBAL_SEARCH_LIMIT;
    const offset = Number.isFinite(offsetValue)
        ? Math.max(Math.trunc(Number(offsetValue)), 0)
        : 0;

    return { limit, offset };
}

export function compareScoredGlobalSearchResults(
    first: ScoredGlobalSearchResult,
    second: ScoredGlobalSearchResult
): number {
    const scoreCompare = first.score - second.score;
    if (scoreCompare !== 0) {
        return scoreCompare;
    }

    const playlistCompare = first.result.playlist_name.localeCompare(
        second.result.playlist_name
    );
    if (playlistCompare !== 0) {
        return playlistCompare;
    }

    const playlistIdCompare = first.result.playlist_id.localeCompare(
        second.result.playlist_id
    );
    if (playlistIdCompare !== 0) {
        return playlistIdCompare;
    }

    const titleCompare = first.result.title.localeCompare(second.result.title);
    if (titleCompare !== 0) {
        return titleCompare;
    }

    return String(first.result.id).localeCompare(String(second.result.id));
}

export function paginateScoredResults<T extends GlobalSearchResult>(
    results: ScoredGlobalSearchResult<T>[],
    pagination: NormalizedGlobalSearchPagination
): T[] {
    return results
        .sort(compareScoredGlobalSearchResults)
        .slice(pagination.offset, pagination.offset + pagination.limit)
        .map((item) => item.result);
}

export function getGlobalSearchCandidateLimit(): number {
    return MAX_GLOBAL_SEARCH_CANDIDATE_LIMIT;
}

export function buildContentMetadataSearchConditions(searchTerm: string) {
    const columns = [
        schema.content.title,
        schema.content.genre,
        schema.content.releaseDate,
        schema.content.country,
        schema.content.director,
        schema.content.cast,
        schema.content.description,
    ];

    return getSqlSearchTokenGroups(searchTerm)
        .map((tokens, index) => {
            const mode =
                index === 0 && isShortSearchTokenGroup(tokens)
                    ? 'prefix'
                    : 'contains';
            const conditions = tokens.flatMap((token) =>
                buildLikePatterns(token, mode).flatMap((pattern) =>
                    columns.map(
                        (column) => sql`${column} LIKE ${pattern} ESCAPE '\\'`
                    )
                )
            );
            return conditions.length > 0 ? or(...conditions) : undefined;
        })
        .filter((condition) => condition !== undefined);
}

export function createXtreamMetadataScorer(searchTerm: string) {
    const scoreText = createSearchTextScorer(searchTerm);
    // Per-query only: repeated provider versions share title scoring work.
    const titles = new Map<string, number | null>();
    return (item: XtreamMetadataSearchCandidate): number | null => {
        const title = item.title ?? '';
        if (!titles.has(title)) titles.set(title, scoreText(title));
        const titleScore = titles.get(title) ?? null;
        if (titleScore !== null) return titleScore;
        const metadataScore = scoreText(catalogSearchText(item as unknown as Record<string, unknown>));
        return metadataScore === null ? null : metadataScore + 100;
    };
}

export function buildRawContentTitleSearchSql(searchTerm: string): SQL[] {
    return getSqlSearchTokenGroups(searchTerm).map((tokens, index) => {
        if (index === 0 && isShortSearchTokenGroup(tokens)) {
            return sql`(${sql.join(
                tokens.flatMap((token) =>
                    buildGlobPrefixPatterns(token).map(
                        (pattern) => sql`c.title GLOB ${pattern}`
                    )
                ),
                sql` OR `
            )})`;
        }

        return sql`(${sql.join(
            tokens.flatMap((token) =>
                buildLikePatterns(token).map(
                    (pattern) => sql`c.title LIKE ${pattern} ESCAPE '\\'`
                )
            ),
            sql` OR `
        )})`;
    });
}

export function dedupeXtreamCandidatesById(
    candidates: XtreamGlobalSearchCandidate[]
): XtreamGlobalSearchCandidate[] {
    const seenIds = new Set<number>();

    return candidates.filter((candidate) => {
        if (seenIds.has(candidate.id)) {
            return false;
        }
        seenIds.add(candidate.id);
        return true;
    });
}

export async function selectXtreamGlobalSearchCandidatesWithTitleIndex(
    db: AppDatabase,
    searchTerm: string,
    types: string[],
    excludeHidden: boolean,
    candidateLimit: number
): Promise<XtreamGlobalSearchCandidate[]> {
    const titleConditions = buildRawContentTitleSearchSql(searchTerm);
    if (titleConditions.length === 0 || types.length === 0) {
        return [];
    }

    return (await db.all(sql`
        SELECT
            c.id AS id,
            c.category_id AS category_id,
            c.title AS title,
            c.rating AS rating,
            c.genre AS genre,
            c.release_date AS releaseDate,
            c.country AS country,
            c.director AS director,
            c.cast AS cast,
            c.description AS description,
            c.added AS added,
            c.poster_url AS poster_url,
            c.direct_source AS direct_source,
            c.xtream_id AS xtream_id,
            c.type AS type,
            cat.name AS category_name,
            cat.playlist_id AS playlist_id,
            p.name AS playlist_name
        FROM content AS c INDEXED BY idx_content_title
        INNER JOIN categories AS cat ON c.category_id = cat.id
        INNER JOIN playlists AS p ON cat.playlist_id = p.id
        WHERE c.available = 1 AND cat.available = 1 AND c.type IN (${sql.join(
            types.map((type) => sql`${type}`),
            sql`, `
        )})
        AND ${sql.join(titleConditions, sql` AND `)}
        ${excludeHidden ? sql`AND cat.hidden = 0` : sql``}
        ORDER BY c.title
        LIMIT ${candidateLimit}
    `)) as XtreamGlobalSearchCandidate[];
}

export async function selectXtreamGlobalSearchCandidatesWithFts(
    db: AppDatabase,
    matchQuery: string,
    types: string[],
    excludeHidden: boolean,
    candidateLimit: number,
    residualTitleConditions: SQL[] = []
): Promise<XtreamGlobalSearchCandidate[]> {
    if (!matchQuery || types.length === 0) {
        return [];
    }

    return (await db.all(sql`
        SELECT
            c.id AS id,
            c.category_id AS category_id,
            c.title AS title,
            c.rating AS rating,
            c.genre AS genre,
            c.release_date AS releaseDate,
            c.country AS country,
            c.director AS director,
            c.cast AS cast,
            c.description AS description,
            c.added AS added,
            c.poster_url AS poster_url,
            c.direct_source AS direct_source,
            c.xtream_id AS xtream_id,
            c.type AS type,
            cat.name AS category_name,
            cat.playlist_id AS playlist_id,
            p.name AS playlist_name
        FROM content_search_fts
        INNER JOIN content AS c ON c.id = content_search_fts.rowid
        INNER JOIN categories AS cat ON c.category_id = cat.id
        INNER JOIN playlists AS p ON cat.playlist_id = p.id
        WHERE content_search_fts MATCH ${matchQuery}
        AND c.available = 1 AND cat.available = 1
        AND c.type IN (${sql.join(
            types.map((type) => sql`${type}`),
            sql`, `
        )})
        ${
            residualTitleConditions.length > 0
                ? sql`AND ${sql.join(residualTitleConditions, sql` AND `)}`
                : sql``
        }
        ${excludeHidden ? sql`AND cat.hidden = 0` : sql``}
        ORDER BY rank, c.title
        LIMIT ${candidateLimit}
    `)) as XtreamGlobalSearchCandidate[];
}

export async function selectXtreamPlaylistSearchCandidatesWithFts(
    db: AppDatabase,
    playlistId: string,
    matchQuery: string,
    types: string[],
    excludeHidden: boolean,
    candidateLimit: number
): Promise<XtreamMetadataSearchCandidate[]> {
    if (!matchQuery || types.length === 0) {
        return [];
    }

    return (await db.all(sql`
        SELECT
            c.id AS id,
            c.category_id AS category_id,
            c.title AS title,
            c.rating AS rating,
            c.genre AS genre,
            c.release_date AS releaseDate,
            c.country AS country,
            c.director AS director,
            c.cast AS cast,
            c.description AS description,
            c.added AS added,
            c.poster_url AS poster_url,
            c.backdrop_url AS backdrop_url,
            c.direct_source AS direct_source,
            c.xtream_id AS xtream_id,
            c.type AS type
        FROM content_search_fts
        INNER JOIN content AS c ON c.id = content_search_fts.rowid
        INNER JOIN categories AS cat ON c.category_id = cat.id
        WHERE content_search_fts MATCH ${matchQuery}
        AND c.available = 1 AND cat.available = 1
        AND cat.playlist_id = ${playlistId}
        AND c.type IN (${sql.join(
            types.map((type) => sql`${type}`),
            sql`, `
        )})
        ${excludeHidden ? sql`AND cat.hidden = 0` : sql``}
        ORDER BY rank, c.title
        LIMIT ${candidateLimit}
    `)) as XtreamMetadataSearchCandidate[];
}

export async function selectXtreamGlobalSearchCandidatesWithContentScan(
    db: AppDatabase,
    searchTerm: string,
    types: string[],
    excludeHidden: boolean,
    candidateLimit: number
): Promise<XtreamGlobalSearchCandidate[]> {
    const conditions = [
        eq(schema.content.available, true),
        eq(schema.categories.available, true),
        inArray(
            schema.content.type,
            types as Array<'live' | 'movie' | 'series'>
        ),
        ...buildContentMetadataSearchConditions(searchTerm),
    ];

    if (excludeHidden) {
        conditions.push(eq(schema.categories.hidden, false));
    }

    return db
        .select({
            ...selectContentFields(),
            category_name: schema.categories.name,
            playlist_id: schema.categories.playlistId,
            playlist_name: schema.playlists.name,
        })
        .from(schema.content)
        .innerJoin(
            schema.categories,
            eq(schema.content.categoryId, schema.categories.id)
        )
        .innerJoin(
            schema.playlists,
            eq(schema.categories.playlistId, schema.playlists.id)
        )
        .where(and(...conditions))
        .orderBy(schema.content.title)
        .limit(candidateLimit);
}
