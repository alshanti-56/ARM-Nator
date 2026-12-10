import { StalkerPortalItem } from '@arm-nator/shared/interfaces';
import type { StalkerCatalogRow } from './stalker.store';

/** The Stalker section an item was favorited from. */
export type StalkerFavoriteKind = 'itv' | 'vod' | 'series';

/**
 * A Stalker row saved in the portal's favorites. Channels, movies and series
 * come from separate portal tables whose ids can collide, so the stored `id`
 * carries the section (`vod:123`) and `source_id` keeps the portal's own id.
 */
export type StalkerFavoriteRecord = StalkerPortalItem & {
    stalker_kind?: StalkerFavoriteKind;
    source_id?: string;
    [key: string]: unknown;
};

const KINDS: readonly StalkerFavoriteKind[] = ['itv', 'vod', 'series'];

function rawRowId(row: Record<string, unknown>): string {
    return String(row['id'] ?? row['stream_id'] ?? '').trim();
}

export function stalkerFavoriteKey(
    kind: StalkerFavoriteKind,
    row: Record<string, unknown>,
): string {
    return `${kind}:${rawRowId(row)}`;
}

/** Older favorites stored the section in `category_id` and a plain id. */
export function stalkerFavoriteKindOf(
    favorite: StalkerFavoriteRecord,
): StalkerFavoriteKind {
    if (favorite.stalker_kind && KINDS.includes(favorite.stalker_kind)) {
        return favorite.stalker_kind;
    }
    const marker = String(favorite.category_id ?? '').trim();
    if (marker === 'itv' || marker === 'radio') return 'itv';
    if (marker === 'series') return 'series';
    const seriesFlag = String(favorite.is_series ?? '').trim();
    if (seriesFlag === '1' || seriesFlag === 'true') return 'series';
    return 'vod';
}

export function isStalkerFavoriteRecord(
    value: unknown,
): value is StalkerFavoriteRecord {
    return typeof value === 'object' && value !== null;
}

export function matchesStalkerFavorite(
    favorite: StalkerFavoriteRecord,
    kind: StalkerFavoriteKind,
    row: Record<string, unknown>,
): boolean {
    const rawId = rawRowId(row);
    if (!rawId) return false;
    if (String(favorite.id ?? '') === `${kind}:${rawId}`) return true;
    return (
        !favorite.source_id &&
        String(favorite.id ?? favorite.stream_id ?? '').trim() === rawId &&
        stalkerFavoriteKindOf(favorite) === kind
    );
}

/** The id the favorites list stores, so it can be removed again. */
export function stalkerFavoriteStoredId(
    favorite: StalkerFavoriteRecord,
): string {
    return String(
        favorite.id ??
            favorite.movie_id ??
            favorite.stream_id ??
            favorite.series_id ??
            '',
    );
}

export function buildStalkerFavorite(
    kind: StalkerFavoriteKind,
    row: StalkerCatalogRow,
): StalkerFavoriteRecord {
    const info = (row['info'] ?? null) as Record<string, unknown> | null;
    const title = String(
        row['o_name'] ?? row['name'] ?? row['title'] ?? info?.['name'] ?? '',
    ).trim();
    const cover =
        stringOrUndefined(row['cover']) ??
        stringOrUndefined(row['screenshot_uri']) ??
        stringOrUndefined(info?.['movie_image']) ??
        stringOrUndefined(row['logo']);
    const favorite = {
        ...(row as Record<string, unknown>),
        id: stalkerFavoriteKey(kind, row),
        source_id: rawRowId(row),
        stalker_kind: kind,
        title,
        added_at: new Date().toISOString(),
    } as StalkerFavoriteRecord;
    if (cover) favorite.cover = cover;
    // Keep the portal's own details; TMDB extras are fetched again on open.
    if (info) {
        favorite['info'] = Object.fromEntries(
            Object.entries(info).filter(([key]) => !key.startsWith('tmdb_')),
        );
    }
    return favorite;
}

/** The portal row as it was when favorited, with its original id. */
export function stalkerFavoriteRow(
    favorite: StalkerFavoriteRecord,
): StalkerCatalogRow {
    const row: Record<string, unknown> = { ...favorite };
    if (favorite.source_id) row['id'] = favorite.source_id;
    delete row['source_id'];
    delete row['stalker_kind'];
    delete row['added_at'];
    return row as StalkerCatalogRow;
}

function stringOrUndefined(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
