import {
  Provider,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from "@angular/core";
import { TranslateService } from "@ngx-translate/core";
import {
  PORTAL_CATALOG_FACADE,
  PortalCatalogFacade,
  PortalCatalogItemProgress,
  PortalCatalogPlaylistMeta,
  PortalCatalogSortMode,
} from "@arm-nator/providers/shared/util";
import {
  StalkerCatalogRow,
  StalkerStore,
  loadStalkerViewingStates,
  stalkerResumeProgressPercent,
  stalkerViewingStateFor,
  type StalkerViewingStates,
} from "@arm-nator/providers/stalker/data-access";

/** Movie and series lists; live TV has its own screen. */
export type StalkerCatalogContentType = "vod" | "series";

type StalkerSortMode = Extract<
  PortalCatalogSortMode,
  "date-desc" | "name-asc" | "name-desc"
>;

/** Rows shown before the viewer scrolls; each scroll step adds this many. */
const RENDER_STEP = 50;
const SORT_STORAGE_KEY = "stalker-category-sort-mode";
const STALKER_SORT_MODES: readonly StalkerSortMode[] = [
  "date-desc",
  "name-asc",
  "name-desc",
];

const isStalkerSortMode = (mode: string | null): mode is StalkerSortMode =>
  STALKER_SORT_MODES.includes(mode as StalkerSortMode);

export interface StalkerCatalogCategory {
  id: string;
  name: string;
}

/**
 * Connects Stalker movies and series to the shared category screen.
 *
 * Stalker portals hand out a catalogue in small server pages instead of one
 * full list, so this loader asks the portal for the next page whenever the
 * shared screen needs more rows (on scroll, or while the screen is not yet
 * full). Everything the viewer sees is the shared screen used for Xtream.
 * Created per route by {@link provideStalkerCatalogFacade}.
 */
export class StalkerCatalogFacadeService implements PortalCatalogFacade<
  StalkerCatalogCategory,
  StalkerCatalogRow,
  StalkerCatalogRow
> {
  private readonly store = inject(StalkerStore);
  private readonly translate = inject(TranslateService);
  private readonly viewingStates = signal<StalkerViewingStates>(new Map());
  private readonly visibleLimit = signal(RENDER_STEP);
  private readonly sortMode = signal<StalkerSortMode>("date-desc");
  /** The category segment as it appears in the address, if any. */
  private routeCategoryId: string | null = null;
  private viewingStatesRequest = 0;

  readonly provider = "stalker" as const;
  readonly pageSizeOptions = [RENDER_STEP] as const;
  readonly availableSortModes = STALKER_SORT_MODES;
  readonly supportsRatingSort = false;
  readonly loadError = this.store.loadError;
  readonly limit = this.visibleLimit.asReadonly();
  readonly pageIndex = signal(0).asReadonly();
  readonly totalPages = signal(1).asReadonly();
  /** Detail pages are routes of their own; nothing is shown inline. */
  readonly selectedItem = signal<StalkerCatalogRow | null>(null).asReadonly();
  readonly contentType = computed(() => this.type);
  readonly contentSortMode = this.sortMode.asReadonly();

  readonly selectedCategory = computed<StalkerCatalogCategory>(() => {
    const id = this.store.selectedCategoryId();
    if (!id || id === "*") {
      return { id: "*", name: this.allItemsLabel() };
    }
    const match = this.store
      .getCategoryResource()
      .find((category) => String(category.category_id) === String(id));
    return {
      id,
      name: match?.category_name ?? this.translate.instant("STALKER.CATEGORY"),
    };
  });
  readonly selectedCategoryTitle = computed(() => this.selectedCategory().name);

  private readonly isActive = computed(
    () => this.store.selectedContentType() === this.type,
  );
  private readonly filteredRows = computed(() => {
    if (!this.isActive()) return [];
    const rows = this.store.getPaginatedContent();
    const mode = this.sortMode();
    if (mode === "date-desc") return rows;
    return [...rows].sort((left, right) => {
      const result = this.title(left).localeCompare(this.title(right), undefined, {
        numeric: true,
        sensitivity: "base",
      });
      return mode === "name-desc" ? -result : result;
    });
  });

  readonly paginatedContent = computed(() =>
    this.filteredRows()
      .slice(0, this.visibleLimit())
      .map((row) => this.toGridRow(row)),
  );
  readonly isPaginatedContentLoading = computed(
    () =>
      this.store.isPaginatedContentLoading() &&
      this.store.getPaginatedContent().length === 0,
  );
  readonly categoryItemCount = computed(
    () => this.store.totalContentItems() || this.filteredRows().length,
  );
  readonly playlist = computed<PortalCatalogPlaylistMeta | null>(() => {
    const playlist = this.store.currentPlaylist();
    if (!playlist) return null;
    return {
      id: String(playlist._id),
      title: playlist.title ?? "Stalker",
      portalUrl: playlist.portalUrl,
      macAddress: playlist.macAddress,
    };
  });

  constructor(private readonly type: StalkerCatalogContentType) {
    // The portal resolves asynchronously when a workspace route opens; start
    // loading once its details are known, and again when the category changes.
    effect(() => {
      const playlist = this.store.currentPlaylist();
      this.store.selectedCategoryId();
      if (playlist && this.isActive()) {
        untracked(() => this.store.preloadSelectedContent());
      }
    });

    // Keep asking the portal for pages until the screen is filled. Scrolling
    // raises the limit, which brings in further pages the same way.
    effect(() => {
      const wanted = this.visibleLimit();
      const have = this.filteredRows().length;
      if (
        this.isActive() &&
        have < wanted &&
        this.store.hasMoreContent() &&
        !this.store.isPaginatedContentLoading()
      ) {
        untracked(() => this.store.loadMore());
      }
    });

    // Watched and in-progress marks for movie posters.
    effect(() => {
      const playlistId = this.store.currentPlaylist()?._id;
      const request = ++this.viewingStatesRequest;
      if (!playlistId || this.type !== "vod" || !this.isActive()) return;
      void loadStalkerViewingStates(playlistId).then((states) => {
        if (request === this.viewingStatesRequest) {
          this.viewingStates.set(states);
        }
      });
    });
  }

  initialize(categoryId?: string | null): void {
    const saved = localStorage.getItem(SORT_STORAGE_KEY);
    if (isStalkerSortMode(saved)) this.sortMode.set(saved);
    this.routeCategoryId = categoryId ?? null;
    this.store.setSelectedContentType(this.type);
    this.store.setSelectedCategory(
      categoryId && categoryId !== "*" ? categoryId : null,
    );
    this.visibleLimit.set(RENDER_STEP);
  }

  /** The portal searches its own catalogue, within the open category. */
  setSearchQuery(query: string): void {
    this.store.setSearchPhrase(query);
  }

  clearSelectedItem(): void {
    this.store.clearSelectedItem();
  }

  setPage(): void {
    // Stalker lists grow as the viewer scrolls; there are no pages to pick.
  }

  setLimit(limit: number): void {
    if (Number.isInteger(limit) && limit > 0) {
      this.visibleLimit.set(Math.max(RENDER_STEP, limit));
    }
  }

  showMoreItems(): void {
    if (this.visibleLimit() < this.filteredRows().length) {
      this.visibleLimit.update((limit) => limit + RENDER_STEP);
      return;
    }
    if (this.store.hasMoreContent()) {
      this.visibleLimit.update((limit) => limit + RENDER_STEP);
    }
  }

  setContentSortMode(mode: PortalCatalogSortMode): void {
    if (!isStalkerSortMode(mode)) return;
    this.sortMode.set(mode);
    localStorage.setItem(SORT_STORAGE_KEY, mode);
  }

  selectItem(item: StalkerCatalogRow): string[] | null {
    const itemId = String(
      item.movie_id ?? item.series_id ?? item.id ?? item.stream_id ?? "",
    ).trim();
    if (!itemId) return null;
    const source =
      this.store
        .getPaginatedContent()
        .find((row) => String(row.id) === String(item.id)) ?? item;
    this.store.setSelectedItem(source);
    return this.routeCategoryId ? [itemId] : ["*", itemId];
  }

  getItemProgress(item: StalkerCatalogRow): PortalCatalogItemProgress {
    const playlistId = this.store.currentPlaylist()?._id;
    if (this.type !== "vod" || !playlistId) return {};
    const state = stalkerViewingStateFor(this.viewingStates(), playlistId, item);
    if (!state) return {};
    if (state.finished) return { isWatched: true };
    const progress = stalkerResumeProgressPercent(state);
    return progress > 0 ? { progress } : {};
  }

  private toGridRow(row: StalkerCatalogRow): StalkerCatalogRow {
    const info =
      row.info && typeof row.info === "object"
        ? (row.info as { movie_image?: unknown })
        : undefined;
    const artwork =
      this.artwork(info?.movie_image) ??
      this.artwork(row.cover) ??
      this.artwork(row.screenshot_uri) ??
      this.artwork(row.logo) ??
      this.artwork(row["movie_image"]) ??
      this.artwork(row["stream_icon"]);
    return {
      ...row,
      title: this.title(row),
      poster_url: artwork,
      cover: artwork,
      stream_icon: artwork,
    };
  }

  private title(row: StalkerCatalogRow): string {
    return String(row.title ?? row.o_name ?? row.name ?? "");
  }

  /** Portals often give artwork as a path relative to the portal address. */
  private artwork(value: unknown): string | undefined {
    if (typeof value !== "string" || !value.trim()) return undefined;
    const artwork = value.trim();
    const portalUrl = this.store.currentPlaylist()?.portalUrl;
    if (!portalUrl || /^https?:\/\//i.test(artwork)) return artwork;
    try {
      return new URL(artwork, portalUrl).toString();
    } catch {
      return artwork;
    }
  }

  private allItemsLabel(): string {
    return this.translate.instant(
      this.type === "series" ? "STALKER.ALL_SERIES" : "STALKER.ALL_MOVIES",
    );
  }
}

export function provideStalkerCatalogFacade(
  type: StalkerCatalogContentType,
): Provider[] {
  return [
    {
      provide: StalkerCatalogFacadeService,
      useFactory: () => new StalkerCatalogFacadeService(type),
    },
    { provide: PORTAL_CATALOG_FACADE, useExisting: StalkerCatalogFacadeService },
  ];
}
