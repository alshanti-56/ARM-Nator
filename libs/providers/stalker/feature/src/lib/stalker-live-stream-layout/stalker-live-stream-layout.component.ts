import { withPlaybackIntent } from "@arm-nator/player/core";
import { readStalkerDiscoveryLiveSelection } from '@arm-nator/shared/interfaces';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
  ElementRef,
  afterRenderEffect,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute } from "@angular/router";
import { NavigationStart, Router } from "@angular/router";
import { combineLatest } from "rxjs";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { TranslatePipe, TranslateService } from "@ngx-translate/core";
import { GridListComponent } from "@arm-nator/providers/shared/ui";
import { ChannelListItemComponent } from "@arm-nator/ui/components";
import {
  PORTAL_PLAYER,
  queryParamSignal,
  CatalogueNavigationStateService,
} from "@arm-nator/providers/shared/util";
import {
  StalkerCatalogRow,
  StalkerFavoritesService,
  StalkerStore,
  loadStalkerViewingStates,
  stalkerResumeProgressPercent,
  stalkerViewingStateFor,
  type StalkerViewingStates,
} from "@arm-nator/providers/stalker/data-access";
import { createStalkerPlaybackRecoveryContext } from "../stalker-playback-recovery";
import { ResolvedPortalPlayback } from "@arm-nator/shared/interfaces";

type StalkerContentType = "itv" | "vod" | "series";
type StalkerViewMode = "grid" | "list";
type StalkerSortMode = "server" | "name-asc" | "name-desc";
const INITIAL_RENDER_LIMIT = 50;
const RENDER_CHUNK = 50;
const STALKER_VIEW_MODE_STORAGE_KEY = "stalker-content-view-mode";

function restoreStalkerViewMode(): StalkerViewMode {
  if (typeof localStorage === "undefined") {
    return "grid";
  }

  return localStorage.getItem(STALKER_VIEW_MODE_STORAGE_KEY) === "list"
    ? "list"
    : "grid";
}

@Component({
  selector: "app-stalker-live-stream-layout",
  standalone: true,
  imports: [
    ChannelListItemComponent,
    GridListComponent,
    MatButtonModule,
    MatIcon,
    MatMenuModule,
    MatTooltipModule,
    TranslatePipe,
  ],
  templateUrl: "./stalker-live-stream-layout.component.html",
  styleUrls: ["./stalker-live-stream-layout.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StalkerLiveStreamLayoutComponent {
  readonly store = inject(StalkerStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly portalPlayer = inject(PORTAL_PLAYER);
  private readonly hostElement = inject(ElementRef<HTMLElement>);
  private readonly navigationState = inject(CatalogueNavigationStateService);
  private readonly favorites = inject(StalkerFavoritesService);
  private readonly translate = inject(TranslateService);
  /** Saved watch progress for this portal, used for poster marks. */
  private readonly viewingStates = signal<StalkerViewingStates>(new Map());
  private viewingStatesRequest = 0;
  private readonly listUrl = signal("");
  private restoredListUrl: string | null = null;
  private readonly discoveryLiveSelection = signal<{
    playlistId: string;
    row: StalkerCatalogRow;
  } | null>(null);

  readonly contentType = signal<StalkerContentType>("itv");
  readonly viewMode = signal<StalkerViewMode>(restoreStalkerViewMode());
  readonly sortMode = signal<StalkerSortMode>("server");
  readonly isRecentlyAdded = signal(false);
  readonly isSearchRoute = signal(false);
  readonly search = queryParamSignal(this.route, "q", (value) =>
    (value ?? "").trim(),
  );
  readonly playbackError = signal<string | null>(null);
  readonly activePlayback = signal<ResolvedPortalPlayback | null>(null);
  readonly visibleLimit = signal(INITIAL_RENDER_LIMIT);
  private playRequestVersion = 0;

  readonly categories = this.store.getCategoryResource;
  readonly channels = this.store.getPaginatedContent;
  readonly loading = this.store.isPaginatedContentLoading;
  readonly hasMore = this.store.hasMoreContent;
  readonly totalContentItems = this.store.totalContentItems;
  readonly loadError = this.store.loadError;
  readonly selectedCategory = this.store.selectedCategoryId;

  readonly filteredChannels = computed(() => {
    const query = this.search().toLowerCase();
    const category = this.selectedCategory();

    const filtered = this.channels().filter((item) => {
      const name = String(item.name ?? item.o_name ?? "").toLowerCase();
      const matchesSearch = !query || name.includes(query);
      const itemCategory = String(
        item.tv_genre_id ?? item.category_id ?? item["genre_id"] ?? "",
      );
      const matchesCategory =
        !category || category === "*" || itemCategory === category;
      return matchesSearch && matchesCategory;
    });

    if (this.sortMode() === "server") {
      return filtered;
    }

    return [...filtered].sort((left, right) => {
      const leftName = this.listTitle(left).toLocaleLowerCase();
      const rightName = this.listTitle(right).toLocaleLowerCase();
      const result = leftName.localeCompare(rightName, undefined, {
        numeric: true,
        sensitivity: "base",
      });
      return this.sortMode() === "name-desc" ? -result : result;
    });
  });

  readonly visibleChannels = computed(() =>
    this.filteredChannels().slice(0, this.visibleLimit()),
  );
  readonly hasMoreVisibleChannels = computed(
    () =>
      this.visibleLimit() < this.filteredChannels().length || this.hasMore(),
  );
  readonly selectedCategoryName = computed(() => {
    if (this.isRecentlyAdded()) {
      return this.t("PORTALS.SIDEBAR.RECENTLY_ADDED");
    }

    if (this.isSearchRoute()) {
      return this.t("PORTALS.SEARCH");
    }

    const selected = this.selectedCategory();
    if (!selected || selected === "*") {
      return this.allItemsLabel();
    }

    return (
      this.categories().find(
        (category) => String(category.category_id) === String(selected),
      )?.category_name ?? this.t("STALKER.CATEGORY")
    );
  });
  readonly contentLabel = computed(() => {
    if (this.isRecentlyAdded()) {
      return this.t("PORTALS.SIDEBAR.RECENTLY_ADDED");
    }

    if (this.isSearchRoute()) {
      return this.t("PORTALS.SEARCH");
    }

    switch (this.contentType()) {
      case "vod":
        return this.t("PORTALS.MOVIES");
      case "series":
        return this.t("PORTALS.SERIES");
      default:
        return this.t("PORTALS.LIVE_TV");
    }
  });
  readonly contentCountLabel = computed(() => {
    const count = this.search().trim()
      ? this.filteredChannels().length
      : this.totalContentItems() || this.filteredChannels().length;
    return this.t(count === 1 ? "STALKER.ONE_ITEM" : "STALKER.ITEM_COUNT", {
      count,
    });
  });
  readonly gridItems = computed(() =>
    this.visibleChannels().map((item) => {
      const { is_series, ...rest } = item;
      const info =
        item.info && typeof item.info === "object"
          ? (item.info as { movie_image?: unknown; cover?: unknown })
          : undefined;
      const artwork =
        this.resolveArtwork(info?.movie_image) ??
        this.resolveArtwork(item.cover) ??
        this.resolveArtwork(item.screenshot_uri) ??
        this.resolveArtwork(item.logo) ??
        this.resolveArtwork(item["movie_image"]) ??
        this.resolveArtwork(item["stream_icon"]);

      return {
        ...rest,
        ...(is_series == null ? {} : { is_series }),
        ...this.progressMarks(item),
        title: item.title ?? item.o_name ?? item.name,
        poster_url: artwork,
        cover: artwork,
        stream_icon: artwork,
      };
    }),
  );
  readonly usesEmbeddedPlayer = computed(() =>
    this.portalPlayer.isEmbeddedPlayer(this.contentType() === "itv"),
  );

  setViewMode(mode: StalkerViewMode): void {
    this.viewMode.set(mode);
    try {
      localStorage.setItem(STALKER_VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage restrictions; the toggle still applies for this view.
    }
  }

  setSortMode(mode: StalkerSortMode): void {
    this.sortMode.set(mode);
  }

  isFavorite(item: StalkerCatalogRow): boolean {
    return this.favorites.isFavorite(this.contentType(), item);
  }

  toggleFavorite(event: Event, item: StalkerCatalogRow): void {
    event.stopPropagation();
    void this.favorites.toggle(this.contentType(), item);
  }

  /** Watched / in-progress marks for movie posters. */
  private progressMarks(
    item: StalkerCatalogRow,
  ): { progress?: number; isWatched?: boolean } {
    const playlistId = this.store.currentPlaylist()?._id;
    if (this.contentType() !== "vod" || !playlistId) return {};
    const state = stalkerViewingStateFor(
      this.viewingStates(),
      playlistId,
      item,
    );
    if (!state) return {};
    if (state.finished) return { isWatched: true };
    const progress = stalkerResumeProgressPercent(state);
    return progress > 0 ? { progress } : {};
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant(key, params);
  }

  listTitle(item: StalkerCatalogRow): string {
    return String(item.title ?? item.o_name ?? item.name ?? "");
  }

  listLogo(item: StalkerCatalogRow): string | undefined {
    const info =
      item.info && typeof item.info === "object"
        ? (item.info as { movie_image?: unknown; cover?: unknown })
        : undefined;
    return (
      this.resolveArtwork(info?.movie_image) ??
      this.resolveArtwork(item.cover) ??
      this.resolveArtwork(item.screenshot_uri) ??
      this.resolveArtwork(item.logo) ??
      this.resolveArtwork(item["movie_image"]) ??
      this.resolveArtwork(item["stream_icon"])
    );
  }

  private resolveArtwork(value: unknown): string | undefined {
    if (typeof value !== "string" || !value.trim()) {
      return undefined;
    }

    const artwork = value.trim();
    const portalUrl = this.store.currentPlaylist()?.portalUrl;
    if (!portalUrl || /^https?:\/\//i.test(artwork)) {
      return artwork;
    }

    try {
      return new URL(artwork, portalUrl).toString();
    } catch {
      return artwork;
    }
  }

  constructor() {
    this.router.events
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((event) => {
        if (event instanceof NavigationStart) this.saveListState();
      });
    afterRenderEffect(() => {
      const url = this.listUrl();
      this.visibleChannels();
      if (!url || this.loading() || this.restoredListUrl === url) return;
      const container = this.scrollElement();
      if (!container) return;
      container.scrollTop =
        this.navigationState.stalkerLists.read(url)?.scrollTop ?? 0;
      this.restoredListUrl = url;
    });
    this.destroyRef.onDestroy(() => {
      this.playRequestVersion += 1;
      this.viewingStatesRequest += 1;
    });

    combineLatest([
      this.route.data,
      this.route.paramMap,
      this.route.queryParamMap,
    ])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(([data, params]) => {
        const routeType = data["contentType"];
        const nextType: StalkerContentType =
          routeType === "vod" || routeType === "series" ? routeType : "itv";
        const categoryId = params.get("categoryId");
        const playlistId = this.route.parent?.snapshot.paramMap.get("id") ?? "";
        const navigationState =
          nextType === "itv"
            ? (this.router.currentNavigation()?.extras.state ??
              window.history.state)
            : null;
        const row =
          nextType === "itv"
            ? readStalkerDiscoveryLiveSelection(navigationState, playlistId)
            : null;
        this.discoveryLiveSelection.set(
          row ? { playlistId, row: row as StalkerCatalogRow } : null,
        );

        this.contentType.set(nextType);
        this.isRecentlyAdded.set(data["recentlyAdded"] === true);
        this.isSearchRoute.set(data["searchRoute"] === true);
        this.store.setSelectedContentType(nextType);
        this.store.setSelectedCategory(categoryId);
        if (nextType === "itv") {
          this.store.preloadItvChannels();
        }
        this.activePlayback.set(null);
        this.playbackError.set(null);
        this.restoredListUrl = null;
        this.listUrl.set(this.router.url);
        const saved = this.navigationState.stalkerLists.read(this.router.url);
        this.visibleLimit.set(saved?.visibleLimit ?? INITIAL_RENDER_LIMIT);
        this.sortMode.set(saved?.sortMode ?? "server");
        if (saved) this.viewMode.set(saved.viewMode);
      });

    effect(() => {
      const search = this.search();
      this.selectedCategory();
      this.contentType();
      const saved = this.navigationState.stalkerLists.read(this.listUrl());
      this.visibleLimit.set(saved?.visibleLimit ?? INITIAL_RENDER_LIMIT);

      if (this.isSearchRoute()) {
        untracked(() => this.store.setSearchPhrase(search));
      }
    });

    effect(() => {
      const selection = this.discoveryLiveSelection(),
        playlist = this.store.currentPlaylist();
      if (
        selection &&
        playlist?._id === selection.playlistId &&
        this.contentType() === "itv"
      ) {
        untracked(() => {
          this.discoveryLiveSelection.set(null);
          void this.play(selection.row);
        });
      }
    });

    effect(() => {
      const playlistId = this.store.currentPlaylist()?._id;
      const type = this.contentType();
      this.listUrl();
      const request = ++this.viewingStatesRequest;
      if (!playlistId || type !== "vod") {
        if (untracked(this.viewingStates).size) this.viewingStates.set(new Map());
        return;
      }
      // Load after this render pass so list scroll restoration runs first.
      setTimeout(() => {
        if (request !== this.viewingStatesRequest) return;
        void loadStalkerViewingStates(playlistId).then((states) => {
          // Skip empty results so a portal with no history causes no redraw.
          if (
            request === this.viewingStatesRequest &&
            (states.size > 0 || this.viewingStates().size > 0)
          ) {
            this.viewingStates.set(states);
          }
        });
      });
    });

    // The workspace route resolves the persisted portal asynchronously.
    // The first route-param emission can therefore happen before the
    // store has credentials; retry once the playlist is actually ready.
    effect(() => {
      const playlist = this.store.currentPlaylist();
      this.contentType();
      this.selectedCategory();
      if (playlist) {
        untracked(() => this.store.preloadSelectedContent());
      }
    });
  }

  async play(
    item: StalkerCatalogRow,
    refreshBeforePlayback = false,
    retrySignal?: AbortSignal,
  ): Promise<void> {
    return withPlaybackIntent(this.portalPlayer, async () => {
      const requestVersion = ++this.playRequestVersion;
      const playlist = this.store.currentPlaylist();
      const playableItem = refreshBeforePlayback
        ? ((await this.store.refreshItvChannel(item)) ?? item)
        : item;
      if (retrySignal?.aborted || requestVersion !== this.playRequestVersion) {
        return;
      }
      this.store.setSelectedItem(playableItem);
      this.playbackError.set(null);

      if (this.contentType() !== "itv") {
        const portalId = this.route.parent?.snapshot.paramMap.get("id");
        const itemId = String(
          playableItem.movie_id ??
            playableItem.series_id ??
            playableItem.id ??
            playableItem.stream_id ??
            "",
        ).trim();
        if (!portalId || !itemId) {
          this.playbackError.set(this.t("STALKER.NO_PORTAL_ID"));
          return;
        }

        this.saveListState();
        await this.router.navigate(
          [
            "/workspace/stalker",
            portalId,
            this.contentType(),
            this.selectedCategory() ?? "*",
            itemId,
          ],
          {
            queryParamsHandling: "preserve",
            state: { catalogueOrigin: this.router.url },
          },
        );
        return;
      }

      try {
        // The retry path already refreshed the row above. Keep playback
        // resolution itself non-blocking so a second full catalog request
        // cannot be queued when that refresh fails.
        const playback = await this.store.resolveItvPlayback(
          playableItem,
          false,
          retrySignal,
          { playlist, selectedContentType: "itv" },
        );
        if (
          retrySignal?.aborted ||
          requestVersion !== this.playRequestVersion
        ) {
          return;
        }
        this.activePlayback.set(playback);

        const items = this.filteredChannels();
        const index = items.findIndex(
          (candidate) => String(candidate.id) === String(playableItem.id),
        );
        await this.portalPlayer.openResolvedPlayback(playback, true, {
          ...createStalkerPlaybackRecoveryContext(playback, ({ signal }) =>
            this.store.resolveItvPlayback(playableItem, false, signal, {
              playlist,
              selectedContentType: "itv",
            }),
          ),
          canPrevious: index > 0,
          canNext: index >= 0 && index < items.length - 1,
          onPrevious: () => {
            const previous = items[index - 1];
            if (previous) void this.play(previous);
          },
          onNext: () => {
            const next = items[index + 1];
            if (next) void this.play(next);
          },
          onRetry: (signal) => this.play(playableItem, true, signal),
        });
      } catch (cause) {
        if (
          retrySignal?.aborted ||
          requestVersion !== this.playRequestVersion
        ) {
          return;
        }
        this.playbackError.set(
          cause instanceof Error
            ? cause.message
            : this.t("STALKER.UNABLE_TO_PLAY"),
        );
      }
    });
  }

  private scrollElement(): HTMLElement | null {
    return this.hostElement.nativeElement.querySelector(
      ".stalker-grid, .stalker-list",
    );
  }

  private saveListState(): void {
    const container = this.scrollElement();
    if (container && this.listUrl())
      this.navigationState.stalkerLists.save(this.listUrl(), {
        scrollTop: container.scrollTop,
        visibleLimit: this.visibleLimit(),
        viewMode: this.viewMode(),
        sortMode: this.sortMode(),
      });
  }

  playGridItem(item: unknown): void {
    const id = String((item as { id?: string | number }).id ?? "");
    const source = this.filteredChannels().find(
      (candidate) => String(candidate.id) === id,
    );
    if (source) {
      void this.play(source);
    }
  }

  loadMore(): void {
    if (this.visibleLimit() < this.filteredChannels().length) {
      this.visibleLimit.update((limit) => limit + RENDER_CHUNK);
      return;
    }

    this.store.loadMore();
  }

  private allItemsLabel(): string {
    switch (this.contentType()) {
      case "vod":
        return this.t("STALKER.ALL_MOVIES");
      case "series":
        return this.t("STALKER.ALL_SERIES");
      default:
        return this.t("CHANNELS.ALL_CHANNELS");
    }
  }
}
