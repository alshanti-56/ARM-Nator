import type { StalkerCatalogRow } from './stalker.store';

export function portalMovieId(row: StalkerCatalogRow | string): string {
    const raw =
        typeof row === 'string'
            ? row
            : String(
                  row.movie_id ??
                      row.series_id ??
                      row.id ??
                      row.stream_id ??
                      '',
              );
    return raw.split(':')[0].trim();
}

export function seasonId(row: StalkerCatalogRow): string {
    return String(row['season_id'] ?? row.id ?? '').trim();
}

export function entityKey(row: StalkerCatalogRow | null): string {
    return row ? portalMovieId(row) : '';
}

export function matchesEntity(
    row: StalkerCatalogRow,
    requestedId: string,
): boolean {
    const requested = portalMovieId(requestedId);
    return entityKey(row) === requested;
}

export function isSeasonRow(row: StalkerCatalogRow): boolean {
    return (
        row['is_season'] === true ||
        Array.isArray(row['series']) ||
        row['season_number'] !== undefined
    );
}

export function createSeriesDeepLinkItem(
    rows: StalkerCatalogRow[],
    requestedId: string,
): StalkerCatalogRow | null {
    const season = rows.find(
        (row) =>
            matchesEntity(row, requestedId) && isSeasonRow(row),
    );
    if (!season) return null;

    const title = readString(
        season,
        'series_title',
        'series_name',
        'o_name',
    );
    return {
        ...season,
        id: portalMovieId(requestedId),
        series_id: portalMovieId(requestedId),
        name: title || `Series ${portalMovieId(requestedId)}`,
        o_name: title || `Series ${portalMovieId(requestedId)}`,
    };
}

export function isEpisodeRow(row: StalkerCatalogRow): boolean {
    return (
        row['is_episode'] === true ||
        row['episode_num'] !== undefined ||
        row['series_number'] !== undefined
    );
}

export function createRegularSeriesEpisodes(
    item: StalkerCatalogRow,
    season: StalkerCatalogRow,
): StalkerCatalogRow[] | null {
    const rawEpisodes = season['series'];
    if (!Array.isArray(rawEpisodes)) {
        return null;
    }

    const parentId = portalMovieId(item);
    const seasonKey = seasonId(season);
    const command = String(season.cmd ?? '').trim();

    return rawEpisodes
        .map((rawEpisode) => {
            const source =
                rawEpisode && typeof rawEpisode === 'object'
                    ? (rawEpisode as Record<string, unknown>)
                    : {};
            const episodeNumber = Number(
                source['episode_num'] ??
                    source['series_number'] ??
                    rawEpisode,
            );
            return { source, episodeNumber };
        })
        .filter(({ episodeNumber }) => Number.isFinite(episodeNumber))
        .map(({ source, episodeNumber }) => ({
            ...season,
            ...source,
            id: `${parentId}:${seasonKey}:${episodeNumber}`,
            name:
                String(source['name'] ?? source['title'] ?? '').trim() ||
                `Episode ${episodeNumber}`,
            o_name:
                String(
                    source['o_name'] ??
                        source['name'] ??
                        source['title'] ??
                        '',
                ).trim() || `Episode ${episodeNumber}`,
            cmd: command,
            series_title: String(item['o_name'] ?? item.name ?? '').trim(),
            series_id: parentId,
            season_id: seasonKey,
            episode_num: episodeNumber,
            series_number: episodeNumber,
            is_episode: true,
            is_regular_series_episode: true,
        }));
}

export function episodeNumber(row: StalkerCatalogRow): number | undefined {
    const raw = row['series_number'] ?? row['episode_num'];
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return undefined;
    }

    const number = Number(raw);
    return Number.isFinite(number) ? number : undefined;
}

export function seasonNumber(row: StalkerCatalogRow): number | undefined {
    const raw = row['season_number'] ?? row['season_id'];
    if (raw === undefined || raw === null) return undefined;

    const parts = String(raw).split(':');
    const number = Number(parts[parts.length - 1]);
    return Number.isFinite(number) ? number : undefined;
}

export function playbackTitle(row: StalkerCatalogRow): string {
    const title = readString(row, 'o_name', 'name', 'title');
    const seriesTitle = readString(row, 'series_title', 'series_name');
    return seriesTitle && episodeNumber(row) !== undefined
        ? `${seriesTitle} - ${title}`
        : title || 'Live TV';
}

export function readString(row: StalkerCatalogRow, ...keys: string[]): string {
    for (const key of keys) {
        const value = row[key];
        if (value !== null && value !== undefined && String(value).trim()) {
            return String(value).trim();
        }
    }
    return '';
}

export function numericContentId(row: StalkerCatalogRow): number {
    const raw = portalMovieId(row);
    const numeric = Number(raw);
    return Number.isSafeInteger(numeric) && numeric > 0
        ? numeric
        : stableNumericId(raw || String(row.id ?? 'content'));
}

export function episodeTrackingId(
    row: StalkerCatalogRow,
    episodeNumber: number | undefined,
): number {
    return stableNumericId(
        `${portalMovieId(row)}:${seasonNumber(row) ?? 0}:${episodeNumber ?? 0}`,
    );
}

export function stableNumericId(value: string): number {
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) {
        hash = (hash * 31 + value.charCodeAt(index)) | 0;
    }
    return Math.abs(hash) || 1;
}

export function filterRowsForParent(
    rows: StalkerCatalogRow[],
    item: StalkerCatalogRow,
    seasonKey?: string,
): StalkerCatalogRow[] {
    const parentId = portalMovieId(item);
    return rows.filter((row) => {
        const rowParent = String(
            row['movie_id'] ?? row['series_id'] ?? row['video_id'] ?? '',
        ).trim();
        const rowSeason = String(
            row['season_id'] ?? row['season'] ?? '',
        ).trim();
        if (rowParent && portalMovieId(rowParent) !== parentId) {
            return false;
        }
        if (seasonKey && rowSeason && rowSeason !== seasonKey) {
            return false;
        }
        return true;
    });
}

export function errorMessage(cause: unknown): string {
    return cause instanceof Error ? cause.message : String(cause);
}
