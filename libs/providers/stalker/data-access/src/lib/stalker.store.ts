import { readProviderSeekPreviews } from "@arm-nator/shared/interfaces";
import { optionalStalkerViewingItem } from '@arm-nator/shared/interfaces';
import { computed, inject, Injectable, signal } from '@angular/core';
import { DataService, TmdbEnrichmentService } from '@arm-nator/services';
import { createLogger } from '@arm-nator/providers/shared/util';
import {
    PlaylistMeta,
    ResolvedPortalPlayback,
    STALKER_REQUEST,
} from '@arm-nator/shared/interfaces';
import { StalkerCategoryItem, StalkerItvChannel } from './models';
import { StalkerVodSource } from './models/stalker-favorite-item.interface';
import {
    enrichStalkerSelectionWithTmdb,
    stalkerSelectionMediaType,
} from './stores/stalker-tmdb-enrichment';
import { isStalkerAuthorizationFailure } from './stalker-response-classification';
import {
    buildStalkerExternalPlaybackHeaders,
    buildStalkerPlaybackRecoveryMetadata,
    getStalkerPortalOrigin,
    isCrossOriginStalkerStream,
    STALKER_STREAM_USER_AGENT,
} from './stalker-live-playback.utils';
import {
    resolveStalkerStaticPlaybackUrl,
    resolveStalkerPlaybackUrl,
} from './stores/utils';
import { StalkerAuthApi } from './stalker-auth.api';
import { getStalkerPortalIdentityFromPlaylist } from './stalker-identity.utils';

import {
    portalMovieId,
    seasonId,
    entityKey,
    matchesEntity,
    isSeasonRow,
    createSeriesDeepLinkItem,
    isEpisodeRow,
    createRegularSeriesEpisodes,
    episodeNumber as readEpisodeNumber,
    seasonNumber as readSeasonNumber,
    playbackTitle,
    readString,
    numericContentId,
    episodeTrackingId,
    filterRowsForParent,
    errorMessage,
} from './stalker-store-rows';

export type StalkerContentType = 'itv' | 'vod' | 'series';
export type StalkerCatalogRow = StalkerItvChannel & Record<string, unknown>;

interface StalkerResponse {
    js?: {
        data?: unknown;
        total_items?: number | string;
        max_page_items?: number | string;
        token?: string;
        cmd?: string;
        error?: string;
    };
    cmd?: string;
}

@Injectable({ providedIn: 'root' })
export class StalkerStore {
    private token = '';
    private tokenPlaylistId = '';
    private tokenIdentity = '';
    private authenticationPromise: Promise<string> | null = null;
    private authenticationKey = '';
    private requestVersion = 0;
    private page = 1;
    private itvLoadedAt = 0;
    private readonly totalItems = signal(0);
    private readonly searchPhraseState = signal('');
    private loadingPromise: Promise<void> | null = null;
    private seriesRequestVersion = 0;
    private tmdbEnrichmentRequestVersion = 0;
    private categoryCountRequestVersion = 0;
    private categoryResourceType: StalkerContentType | null = null;

    readonly currentPlaylist = signal<PlaylistMeta | undefined>(undefined);
    readonly selectedContentType = signal<StalkerContentType>('itv');
    readonly selectedCategoryId = signal<string | null>(null);
    readonly selectedItem = signal<StalkerCatalogRow | null>(null);
    readonly getCategoryResource = signal<StalkerCategoryItem[]>([]);
    readonly getPaginatedContent = signal<StalkerCatalogRow[]>([]);
    readonly seriesSeasons = signal<StalkerCatalogRow[]>([]);
    readonly seriesEpisodes = signal<StalkerCatalogRow[]>([]);
    readonly isPaginatedContentLoading = signal(false);
    readonly isSeriesSeasonsLoading = signal(false);
    readonly isSeriesEpisodesLoading = signal(false);
    /** The last error raised while loading seasons or episodes for a series. */
    readonly seriesLoadError = signal<string | null>(null);
    readonly loadError = signal<string | null>(null);
    readonly hasMoreContent = computed(
        () => this.getPaginatedContent().length < this.totalItems(),
    );

    readonly totalContentItems = this.totalItems.asReadonly();
    readonly searchPhrase = this.searchPhraseState.asReadonly();

    private readonly authApi: StalkerAuthApi;
    private readonly tmdbEnrichment = inject(TmdbEnrichmentService);

    constructor(private readonly data: DataService) {
        this.authApi = new StalkerAuthApi(
            data,
            createLogger('StalkerStore'),
        );
    }

    setCurrentPlaylist(playlist?: PlaylistMeta): void {
        if (playlist?._id === this.currentPlaylist()?._id) {
            return;
        }

        this.requestVersion += 1;
        this.categoryCountRequestVersion += 1;
        this.loadingPromise = null;
        this.token = '';
        this.tokenPlaylistId = '';
        this.tokenIdentity = '';
        this.authenticationPromise = null;
        this.authenticationKey = '';
        this.itvLoadedAt = 0;
        this.categoryResourceType = null;
        this.currentPlaylist.set(playlist);
        this.getCategoryResource.set([]);
        this.resetContent();
        this.loadError.set(null);
    }

    setSelectedContentType(type: StalkerContentType): void {
        if (this.selectedContentType() === type) {
            return;
        }
        this.selectedContentType.set(type);
        this.selectedCategoryId.set(null);
        this.setSelectedItem(null);
        this.categoryResourceType = null;
        this.getCategoryResource.set([]);
        this.resetContent();
    }

    setSelectedCategory(id: string | null): void {
        const currentCategory = this.selectedCategoryId() ?? '*';
        const nextCategory = id ?? '*';
        if (currentCategory === nextCategory) {
            return;
        }

        this.selectedCategoryId.set(id);
        this.page = 1;
        this.setSelectedItem(null);

        // ITV is loaded once and filtered locally. This makes category changes
        // instant and avoids repeating a 11K-channel request per click.
        if (this.selectedContentType() !== 'itv') {
            this.getPaginatedContent.set([]);
            void this.loadContent();
        }
    }

    setSelectedItem(item: StalkerCatalogRow | null): void {
        const enrichmentVersion = ++this.tmdbEnrichmentRequestVersion;
        const previousKey = entityKey(this.selectedItem());
        const nextKey = entityKey(item);
        if (previousKey !== nextKey) {
            this.seriesRequestVersion += 1;
            this.seriesSeasons.set([]);
            this.seriesEpisodes.set([]);
            this.seriesLoadError.set(null);
        }
        this.selectedItem.set(item);

        // Best-effort TMDB enrichment is applied to the active Stalker
        // selection so both movie and series detail views can render the same
        // metadata, artwork, cast chips, recommendations, and trailers as
        // Xtream. The callback writes directly to the signal to avoid
        // re-entering this selection method and starting another lookup.
        const contentType = this.selectedContentType();
        if (
            item &&
            (contentType === 'vod' || contentType === 'series')
        ) {
            void enrichStalkerSelectionWithTmdb(
                this,
                this.tmdbEnrichment,
                item as StalkerVodSource,
                stalkerSelectionMediaType(item as StalkerVodSource, contentType),
                (enriched) => {
                    if (enrichmentVersion !== this.tmdbEnrichmentRequestVersion) {
                        return;
                    }
                    this.selectedItem.set(enriched as StalkerCatalogRow);
                },
            );
        }
    }

    clearSelectedItem(): void {
        this.seriesRequestVersion += 1;
        this.selectedItem.set(null);
        this.seriesSeasons.set([]);
        this.seriesEpisodes.set([]);
        this.seriesLoadError.set(null);
        this.isSeriesSeasonsLoading.set(false);
        this.isSeriesEpisodesLoading.set(false);
    }

    setSearchPhrase(phrase: string): void {
        const normalizedPhrase = phrase.trim();
        if (this.searchPhraseState() === normalizedPhrase) {
            return;
        }

        this.searchPhraseState.set(normalizedPhrase);
        this.page = 1;
        this.getPaginatedContent.set([]);
        this.totalItems.set(0);

        if (this.selectedContentType() !== 'itv') {
            void this.loadContent();
        }
    }

    resetCategories(): void {
        this.getCategoryResource.set([]);
    }

    preloadItvChannels(): void {
        void this.loadContent();
    }

    /**
     * Re-read one ITV row before a manual playback retry. Many Stalker
     * installations embed a short-lived `play_token` in the catalog `cmd`;
     * replaying that same row after a 4xx response only replays the expired
     * URL. Refreshing the complete ITV catalog is intentionally opt-in and
     * only used by the retry path, never for ordinary channel clicks.
     */
    async refreshItvChannel(
        item: StalkerCatalogRow,
    ): Promise<StalkerCatalogRow | null> {
        const playlist = this.currentPlaylist();
        const itemId = String(item.id ?? item.stream_id ?? '').trim();
        if (!playlist?.portalUrl || !playlist.macAddress || !itemId) {
            return null;
        }

        try {
            await this.authenticate(playlist);
            const response = await this.request(playlist, 'get_all_channels', {
                type: 'itv',
            });
            const refreshed = this.rowsFrom(response).find((row) =>
                matchesEntity(row, itemId),
            );
            this.itvLoadedAt = Date.now();
            if (!refreshed) {
                return null;
            }

            const rows = this.getPaginatedContent();
            const index = rows.findIndex((row) =>
                matchesEntity(row, itemId),
            );
            if (index >= 0) {
                const nextRows = [...rows];
                nextRows[index] = refreshed;
                this.getPaginatedContent.set(nextRows);
            }
            const selected = this.selectedItem();
            if (selected && matchesEntity(selected, itemId)) {
                this.selectedItem.set(refreshed);
            }
            return refreshed;
        } catch {
            // A retry should leave the existing player/error state intact if
            // the catalog refresh itself cannot reach the portal.
            return null;
        }
    }

    preloadSelectedContent(): void {
        void this.loadContent();
    }

    loadMore(): void {
        if (
            this.selectedContentType() !== 'itv' &&
            !this.isPaginatedContentLoading() &&
            this.hasMoreContent()
        ) {
            this.page += 1;
            void this.loadContent(true);
        }
    }

    async loadContentItem(
        type: Exclude<StalkerContentType, 'itv'>,
        itemId: string,
    ): Promise<StalkerCatalogRow | null> {
        const playlist = this.currentPlaylist();
        const normalizedItemId = itemId.trim();
        if (!playlist || !normalizedItemId) return null;

        try {
            const cachedItem = this.getPaginatedContent().find((row) =>
                matchesEntity(row, normalizedItemId),
            );
            if (cachedItem) {
                this.setSelectedItem(cachedItem);
                return cachedItem;
            }

            await this.authenticate(playlist);
            const catalogResponse = await this.request(
                playlist,
                'get_ordered_list',
                {
                    type,
                    category: this.selectedCategoryId() ?? '*',
                    p: 1,
                },
            );
            let catalogItem = this.rowsFrom(catalogResponse).find((row) =>
                matchesEntity(row, normalizedItemId),
            );
            const totalItems = Number(catalogResponse.js?.total_items ?? 0);
            const reportedPageSize = Number(
                catalogResponse.js?.max_page_items ??
                    this.rowsFrom(catalogResponse).length,
            );
            const pageSize =
                Number.isFinite(reportedPageSize) && reportedPageSize > 0
                    ? reportedPageSize
                    : Math.max(1, this.rowsFrom(catalogResponse).length);
            const maxPages = Math.min(
                50,
                totalItems > 0 ? Math.ceil(totalItems / pageSize) : 1,
            );
            for (let page = 2; !catalogItem && page <= maxPages; page += 1) {
                const nextPage = await this.request(
                    playlist,
                    'get_ordered_list',
                    {
                        type,
                        category: this.selectedCategoryId() ?? '*',
                        p: page,
                    },
                );
                const pageRows = this.rowsFrom(nextPage);
                catalogItem = pageRows.find((row) =>
                    matchesEntity(row, normalizedItemId),
                );
                if (pageRows.length === 0) break;
            }
            if (catalogItem) {
                this.setSelectedItem(catalogItem);
                return catalogItem;
            }

            // A regular-series detail request returns its seasons, not the
            // catalog item itself. Do not mistake a season row for the show.
            const response = await this.request(playlist, 'get_ordered_list', {
                type,
                movie_id: portalMovieId(normalizedItemId),
                p: 1,
            });
            const detailRows = this.rowsFrom(response);
            const item =
                detailRows.find(
                    (row) =>
                        matchesEntity(row, normalizedItemId) &&
                        (type === 'vod' || !isSeasonRow(row)),
                ) ??
                (type === 'series'
                    ? createSeriesDeepLinkItem(
                          detailRows,
                          normalizedItemId,
                      )
                    : null);
            if (item) this.setSelectedItem(item);
            return item ?? null;
        } catch (cause) {
            this.loadError.set(errorMessage(cause));
            return null;
        }
    }

    async loadSeriesSeasons(
        item: StalkerCatalogRow,
        requestType: 'series' | 'vod' = 'series',
    ): Promise<StalkerCatalogRow[]> {
        const playlist = this.currentPlaylist();
        if (!playlist) return [];

        const itemKey = entityKey(item);
        const requestVersion = ++this.seriesRequestVersion;
        this.seriesSeasons.set([]);
        this.seriesEpisodes.set([]);
        this.seriesLoadError.set(null);
        this.isSeriesSeasonsLoading.set(true);

        try {
            const response = await this.request(playlist, 'get_ordered_list', {
                type: requestType,
                movie_id: portalMovieId(item),
                p: 1,
            });
            if (!this.isCurrentSeriesRequest(itemKey, requestVersion)) {
                return [];
            }

            const rows = this.rowsFrom(response);
            const result = filterRowsForParent(
                rows.filter((row) => isSeasonRow(row)),
                item,
            );
            this.seriesSeasons.set(result);
            return result;
        } catch (cause) {
            if (this.isCurrentSeriesRequest(itemKey, requestVersion)) {
                this.seriesLoadError.set(errorMessage(cause));
                this.loadError.set(errorMessage(cause));
            }
            return [];
        } finally {
            if (this.isCurrentSeriesRequest(itemKey, requestVersion)) {
                this.isSeriesSeasonsLoading.set(false);
            }
        }
    }

    async loadSeriesEpisodes(
        item: StalkerCatalogRow,
        season: StalkerCatalogRow,
        requestType: 'series' | 'vod' = 'series',
    ): Promise<StalkerCatalogRow[]> {
        const playlist = this.currentPlaylist();
        if (!playlist) return [];

        const itemKey = entityKey(item);
        const seasonKey = seasonId(season);
        const requestVersion = ++this.seriesRequestVersion;
        this.seriesEpisodes.set([]);
        this.seriesLoadError.set(null);
        this.isSeriesEpisodesLoading.set(true);

        const regularEpisodes = createRegularSeriesEpisodes(item, season);
        if (regularEpisodes) {
            if (this.isCurrentSeriesRequest(itemKey, requestVersion)) {
                this.seriesEpisodes.set(regularEpisodes);
                this.isSeriesEpisodesLoading.set(false);
            }
            return regularEpisodes;
        }

        try {
            const response = await this.request(playlist, 'get_ordered_list', {
                type: requestType === 'series' ? 'vod' : requestType,
                movie_id: portalMovieId(item),
                season_id: seasonKey,
                p: 1,
            });
            if (!this.isCurrentSeriesRequest(itemKey, requestVersion)) {
                return [];
            }

            const episodes = filterRowsForParent(
                this.rowsFrom(response).filter((row) => isEpisodeRow(row)),
                item,
                seasonKey,
            );
            this.seriesEpisodes.set(episodes);
            return episodes;
        } catch (cause) {
            if (this.isCurrentSeriesRequest(itemKey, requestVersion)) {
                this.seriesLoadError.set(errorMessage(cause));
                this.loadError.set(errorMessage(cause));
            }
            return [];
        } finally {
            if (this.isCurrentSeriesRequest(itemKey, requestVersion)) {
                this.isSeriesEpisodesLoading.set(false);
            }
        }
    }

    async resolveItvPlayback(
        item: StalkerCatalogRow,
        refreshStaleItv = false,
        signal?: AbortSignal,
        options?: {
            readonly playlist?: PlaylistMeta | null;
            readonly selectedContentType?: StalkerContentType;
        },
    ): Promise<ResolvedPortalPlayback> {
        this.throwIfPlaybackAborted(signal);
        const playlist = options?.playlist ?? this.currentPlaylist();
        const selectedContentType =
            options?.selectedContentType ?? this.selectedContentType();
        if (!playlist?.portalUrl || !playlist.macAddress) {
            throw new Error('Stalker portal credentials are missing');
        }

        let playableItem = item;
        let command = String(
            playableItem.cmd ?? playableItem['url'] ?? playableItem.id ?? '',
        ).trim();
        if (!command) {
            throw new Error('This item has no playable stream command');
        }

        const episodeNumber = readEpisodeNumber(playableItem);
        let staticStreamUrl =
            episodeNumber === undefined
                ? resolveStalkerStaticPlaybackUrl(playableItem, command)
                : null;

        // Some Stalker portals put a five-second-ish `play_token` directly in
        // every ITV catalog row even when both temporary-link flags are zero.
        // The row is valid, but it can expire while the user browses. Refresh
        // only tokenized ITV rows after the catalog has aged; ordinary static
        // CDN commands and VOD/series playback keep the fast path.
        if (
            selectedContentType === 'itv' &&
            staticStreamUrl &&
            refreshStaleItv &&
            this.shouldRefreshItvPlayback(staticStreamUrl)
        ) {
            const refreshed = await this.refreshItvChannel(playableItem);
            this.throwIfPlaybackAborted(signal);
            if (refreshed) {
                playableItem = refreshed;
                command = String(
                    playableItem.cmd ??
                        playableItem['url'] ??
                        playableItem.id ??
                        '',
                ).trim();
                staticStreamUrl = resolveStalkerStaticPlaybackUrl(
                    playableItem,
                    command,
                );
            }
        }

        let normalizedStreamUrl: string;
        const canResolveAgain = !staticStreamUrl;
        if (staticStreamUrl) {
            // Ministra/Stalker rows normally contain a complete `cmd` and
            // explicitly set both temporary-link flags to zero. Calling
            // create_link for those rows is incorrect: several portals
            // return a syntactically valid `play/live.php` URL with an empty
            // `stream` query value, which can never play. Honor the portal's
            // static-link decision and only mint when the row asks for it (or
            // when the command is not independently playable).
            // Catalog loading normally warms the session first, but ITV can
            // also be opened from a persisted route before that request has
            // completed. Warm same-host streams here so their MAC/token
            // headers are present; keep this best-effort because a static CDN
            // may be playable even while the portal handshake is offline.
            if (!isCrossOriginStalkerStream(playlist, staticStreamUrl)) {
                await this.authenticate(playlist).catch(() => undefined);
                this.throwIfPlaybackAborted(signal);
            }
            normalizedStreamUrl = staticStreamUrl;
        } else {
            this.throwIfPlaybackAborted(signal);
            const response = await this.request(playlist, 'create_link', {
                cmd: command,
                type:
                    selectedContentType === 'series'
                        ? 'vod'
                        : selectedContentType,
                disable_ad: '0',
                download: '0',
                JsHttpRequest: '1-xml',
                ...(episodeNumber === undefined
                    ? {}
                    : { series: episodeNumber }),
            });
            this.throwIfPlaybackAborted(signal);
            const responseCommand = String(
                response?.js?.cmd ?? response?.cmd ?? '',
            ).trim();
            if (!responseCommand) {
                throw new Error(
                    response?.js?.error ||
                        'The portal did not return a playback URL',
                );
            }

            normalizedStreamUrl = resolveStalkerPlaybackUrl(
                playlist.portalUrl,
                command,
                responseCommand,
            );
        }

        const effectivePlaylist = playlist;
        const headers = buildStalkerExternalPlaybackHeaders(
            effectivePlaylist,
            this.currentTokenFor(effectivePlaylist),
            normalizedStreamUrl,
        );
        const crossOriginStream = isCrossOriginStalkerStream(
            effectivePlaylist,
            normalizedStreamUrl,
        );
        const portalOrigin = getStalkerPortalOrigin(effectivePlaylist);
        const parentId = numericContentId(playableItem);
        const isEpisode = episodeNumber !== undefined;

        const seasonNumber = isEpisode ? readSeasonNumber(item) : undefined;
        const viewing = selectedContentType === 'itv' ? null : optionalStalkerViewingItem(effectivePlaylist._id, playableItem, { episodeNumber, seasonNumber, categoryId: this.selectedCategoryId() ?? '*' });
        return {
            ...(viewing ? { itemIdentity: viewing.identity, seriesIdentity: viewing.seriesIdentity, work: viewing.work, historyContext: viewing.activity } : {}),
            streamUrl: normalizedStreamUrl,
            seekPreviews: readProviderSeekPreviews(playableItem),
            title: playbackTitle(playableItem),
            thumbnail: readString(
                playableItem,
                'cover',
                'stream_icon',
                'logo',
            ),
            isLive: selectedContentType === 'itv',
            recovery: buildStalkerPlaybackRecoveryMetadata(
                effectivePlaylist,
                normalizedStreamUrl,
                canResolveAgain
            ),
            requestPolicy: {
                accountRef: effectivePlaylist._id,
                loginCookies: true,
                portalCredentials: true,
            },
            userAgent:
                headers['User-Agent'] ||
                effectivePlaylist.userAgent ||
                STALKER_STREAM_USER_AGENT,
            headers,
            referer: crossOriginStream
                ? undefined
                : effectivePlaylist.referrer || portalOrigin,
            origin: crossOriginStream
                ? undefined
                : effectivePlaylist.origin || portalOrigin,
            contentInfo:
                !viewing
                    ? undefined
                    : {
                          playlistId: effectivePlaylist._id,
                          contentXtreamId: isEpisode
                              ? episodeTrackingId(item, episodeNumber)
                              : parentId,
                          contentType: isEpisode ? 'episode' : 'vod',
                          seriesXtreamId: isEpisode ? parentId : undefined,
                          seasonNumber: isEpisode
                              ? readSeasonNumber(item)
                              : undefined,
                          episodeNumber,
                      },
        };
    }

    private async loadContent(append = false): Promise<void> {
        const playlist = this.currentPlaylist();
        if (!playlist?.portalUrl || !playlist.macAddress) {
            this.loadError.set(
                'Stalker portal credentials are missing for this source.',
            );
            return;
        }

        if (this.loadingPromise) {
            return this.loadingPromise;
        }

        const version = this.requestVersion;
        this.isPaginatedContentLoading.set(true);
        this.loadError.set(null);

        this.loadingPromise = this.loadContentRequest(playlist, append, version)
            .catch((cause) => {
                if (version === this.requestVersion) {
                    this.loadError.set(errorMessage(cause));
                }
            })
            .finally(() => {
                if (version === this.requestVersion) {
                    this.isPaginatedContentLoading.set(false);
                }
                this.loadingPromise = null;
            });

        return this.loadingPromise;
    }

    private throwIfPlaybackAborted(signal?: AbortSignal): void {
        if (!signal?.aborted) return;
        const error = new Error('Stalker playback resolution was aborted');
        error.name = 'AbortError';
        throw error;
    }

    private async loadContentRequest(
        playlist: PlaylistMeta,
        append: boolean,
        version: number,
    ): Promise<void> {
        await this.authenticate(playlist);
        const type = this.selectedContentType();
        let categoryRows = this.getCategoryResource();
        const shouldLoadCategories =
            this.categoryResourceType !== type || categoryRows.length === 0;
        if (shouldLoadCategories) {
            const categories = await this.request(
                playlist,
                type === 'itv' ? 'get_genres' : 'get_categories',
                { type },
            );
            categoryRows = this.rowsFrom(categories).map((row) => ({
                category_id: String(row.id ?? row.category_id ?? '*'),
                category_name: String(
                    row.title ??
                        row['category_name'] ??
                        row.name ??
                        'Uncategorized',
                ),
                type,
                censored: Boolean(row['censored']),
                ...(Number.isFinite(
                    Number(row['count'] ?? row['total_items'] ?? row['items_count']),
                )
                    ? {
                          count: Number(
                              row['count'] ??
                                  row['total_items'] ??
                                  row['items_count'],
                          ),
                      }
                    : {}),
            }));
            this.categoryResourceType = type;
        }

        let response: StalkerResponse;
        if (type === 'itv') {
            response = await this.request(playlist, 'get_all_channels', {
                type,
            });
            if (this.rowsFrom(response).length === 0) {
                response = await this.request(playlist, 'get_ordered_list', {
                    type,
                    p: 1,
                    category: '*',
                });
            }
        } else {
            response = await this.request(playlist, 'get_ordered_list', {
                type,
                p: this.page,
                // Newest additions first, matching "Date added (latest first)".
                sortby: 'added',
                category: this.selectedCategoryId() ?? '*',
                ...(this.searchPhrase() ? { search: this.searchPhrase() } : {}),
            });
        }

        if (version !== this.requestVersion) return;
        const rows = this.rowsFrom(response);
        if (rows.length === 0) {
            throw new Error(
                response?.js?.error ||
                    'The Stalker portal returned no content.',
            );
        }

        const reportedTotal = Number(response?.js?.total_items ?? rows.length);
        const existingRows = this.getPaginatedContent();
        const nextRows = append ? [...existingRows, ...rows] : rows;
        this.totalItems.set(
            Number.isFinite(reportedTotal)
                ? Math.max(reportedTotal, nextRows.length)
                : nextRows.length,
        );
        this.getPaginatedContent.set(nextRows);
        const selectedCategory = this.selectedCategoryId();
        const categoriesWithSelectedCount = categoryRows.map((category) =>
            selectedCategory &&
            selectedCategory !== '*' &&
            String(category.category_id) === String(selectedCategory) &&
            Number.isFinite(reportedTotal)
                ? { ...category, count: reportedTotal }
                : category,
        );
        if (shouldLoadCategories) {
            this.getCategoryResource.set(categoriesWithSelectedCount);
        } else if (
            selectedCategory &&
            selectedCategory !== '*' &&
            Number.isFinite(reportedTotal)
        ) {
            const selectedId = String(selectedCategory);
            this.getCategoryResource.set(
                this.getCategoryResource().map((category) =>
                    String(category.category_id) === selectedId
                        ? { ...category, count: reportedTotal }
                        : category,
                ),
            );
        }
        if (type !== 'itv' && shouldLoadCategories) {
            void this.loadCategoryCounts(
                playlist,
                categoriesWithSelectedCount,
                version,
            );
        }
        if (type === 'itv') {
            this.itvLoadedAt = Date.now();
        }
    }

    private async loadCategoryCounts(
        playlist: PlaylistMeta,
        categories: StalkerCategoryItem[],
        requestVersion: number,
    ): Promise<void> {
        const countVersion = ++this.categoryCountRequestVersion;
        const pending = categories.filter(
            (category) =>
                String(category.category_id) !== '*' &&
                !Number.isFinite(Number(category.count)),
        );

        for (let offset = 0; offset < pending.length; offset += 6) {
            if (
                requestVersion !== this.requestVersion ||
                countVersion !== this.categoryCountRequestVersion
            ) {
                return;
            }

            const batch = pending.slice(offset, offset + 6);
            const results = await Promise.all(
                batch.map(async (category) => {
                    try {
                        const response = await this.request(
                            playlist,
                            'get_ordered_list',
                            {
                                type: this.selectedContentType(),
                                p: 1,
                                category: category.category_id,
                                page_items: 1,
                            },
                        );
                        const count = Number(response?.js?.total_items);
                        return Number.isFinite(count)
                            ? { id: category.category_id, count: Math.max(0, count) }
                            : null;
                    } catch {
                        return null;
                    }
                }),
            );

            if (
                requestVersion !== this.requestVersion ||
                countVersion !== this.categoryCountRequestVersion
            ) {
                return;
            }

            const updates = results.filter(
                (result): result is { id: string; count: number } =>
                    result !== null,
            );
            if (updates.length > 0) {
                const updateById = new Map(
                    updates.map((update) => [String(update.id), update.count]),
                );
                this.getCategoryResource.set(
                    this.getCategoryResource().map((category) => {
                        const count = updateById.get(String(category.category_id));
                        return count === undefined ? category : { ...category, count };
                    }),
                );
            }
        }
    }

    private request(
        playlist: PlaylistMeta,
        action: string,
        params: Record<string, string | number>,
        token?: string,
    ): Promise<StalkerResponse> {
        const requestToken =
            token ??
            (this.tokenPlaylistId === playlist._id &&
            this.tokenIdentity === this.playlistIdentity(playlist)
                ? this.token
                : '');
        return this.sendRequest(playlist, action, params, requestToken).then(
            async (response) => {
                if (
                    action !== 'handshake' &&
                    action !== 'get_profile' &&
                    isStalkerAuthorizationFailure(response)
                ) {
                    await this.authenticate(playlist, true);
                    return this.sendRequest(
                        playlist,
                        action,
                        params,
                        this.currentTokenFor(playlist),
                    );
                }
                return response;
            },
        );
    }

    private sendRequest(
        playlist: PlaylistMeta,
        action: string,
        params: Record<string, string | number>,
        token: string,
    ): Promise<StalkerResponse> {
        const portalUrl = playlist.portalUrl!.replace(/\/+$/, '');
        const url = portalUrl.endsWith('.php')
            ? playlist.portalUrl!
            : `${portalUrl}/portal.php`;
        return Promise.resolve(
            this.data.sendIpcEvent(STALKER_REQUEST, {
                url,
                macAddress: playlist.macAddress,
                serialNumber:
                    playlist.stalkerSerialNumber ||
                    (playlist as any).serialNumber,
                token,
                params: { ...params, action },
            }),
        );
    }

    private rowsFrom(
        response: StalkerResponse | undefined,
    ): StalkerCatalogRow[] {
        const data = response?.js?.data;
        if (Array.isArray(data)) return data as StalkerCatalogRow[];
        if (Array.isArray(response?.js))
            return response.js as unknown as StalkerCatalogRow[];
        return [];
    }

    private async authenticate(
        playlist: PlaylistMeta,
        force = false,
    ): Promise<string> {
        const key = `${playlist._id}:${this.playlistIdentity(playlist)}`;
        if (this.authenticationPromise && this.authenticationKey === key) {
            return this.authenticationPromise;
        }

        // Playback and catalog requests share this in-memory session. A
        // normal call must not perform a second handshake just because a
        // player was opened after the catalog loaded; strict portals can
        // invalidate the previous token when that happens. Only an explicit
        // recovery path (or an authorization failure) may force a new one.
        const cachedToken = this.currentTokenFor(playlist);
        if (!force && cachedToken) {
            return cachedToken;
        }

        if (force) {
            this.token = '';
            this.tokenPlaylistId = '';
            this.tokenIdentity = '';
        }

        this.authenticationKey = key;
        this.authenticationPromise = (async () => {
            if (!playlist.portalUrl || !playlist.macAddress) {
                throw new Error(
                    'Stalker portal URL and MAC address are required',
                );
            }

            // Use the same complete handshake/profile flow as import and
            // session repair. The old local handshake called get_profile with
            // only `action`, which makes real Ministra portals return `js:false`
            // and leaves every subsequent catalog request empty.
            const auth = await this.authApi.authenticate(
                playlist.portalUrl,
                playlist.macAddress,
                getStalkerPortalIdentityFromPlaylist(playlist),
                {
                    storedToken: force ? undefined : playlist.stalkerToken,
                    credentials: {
                        username: playlist.username,
                        password: playlist.password,
                    },
                    skipProfileWhenReused:
                        !force &&
                        playlist.stalkerWatchdogTimeout !== undefined,
                },
            );
            const token = auth.token;
            this.token = token;
            this.tokenPlaylistId = playlist._id;
            this.tokenIdentity = this.playlistIdentity(playlist);
            return token;
        })().finally(() => {
            this.authenticationPromise = null;
            this.authenticationKey = '';
        });

        return this.authenticationPromise;
    }

    private playlistIdentity(playlist: PlaylistMeta): string {
        return [
            playlist.portalUrl ?? '',
            playlist.macAddress ?? '',
            playlist.stalkerSerialNumber ??
                (playlist as any).serialNumber ??
                '',
        ]
            .map((value) => String(value).trim().toLowerCase())
            .join('|');
    }

    private currentTokenFor(playlist: PlaylistMeta): string {
        return this.tokenPlaylistId === playlist._id &&
            this.tokenIdentity === this.playlistIdentity(playlist)
            ? this.token
            : '';
    }

    private isCurrentSeriesRequest(
        itemKey: string,
        requestVersion: number,
    ): boolean {
        return (
            requestVersion === this.seriesRequestVersion &&
            itemKey === entityKey(this.selectedItem())
        );
    }

    private shouldRefreshItvPlayback(streamUrl: string): boolean {
        if (Date.now() - this.itvLoadedAt < 3500) {
            return false;
        }

        try {
            const query = new URL(streamUrl).searchParams;
            return [
                'play_token',
                'playtoken',
                'token',
                'expires',
                'expire',
            ].some((key) => query.has(key));
        } catch {
            return false;
        }
    }

    private resetContent(): void {
        this.seriesRequestVersion += 1;
        this.page = 1;
        this.searchPhraseState.set('');
        this.totalItems.set(0);
        this.getPaginatedContent.set([]);
        this.seriesSeasons.set([]);
        this.seriesEpisodes.set([]);
        this.seriesLoadError.set(null);
        this.isSeriesSeasonsLoading.set(false);
        this.isSeriesEpisodesLoading.set(false);
    }
}
