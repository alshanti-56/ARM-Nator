/* eslint-disable max-lines */
import { computed } from "@angular/core";
import {
  patchState,
  signalStoreFeature,
  withComputed,
  withMethods,
  withState,
} from "@ngrx/signals";
import { ContentType, XtreamContentLoadState } from "../../xtream-state";
import {
  catalogGenreValues,
  catalogSearchText,
  catalogTitle,
  catalogYear,
  canonicalCatalogGenre,
  collectCatalogGenres,
  collectCatalogYears,
  normalizeTitleKeys,
} from "@arm-nator/shared/interfaces";

/**
 * Module-level collator — allocating Intl.Collator is expensive;
 * one shared instance avoids repeated allocation on every sort call.
 */
const COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export type XtreamCategorySortMode =
  | "date-desc"
  | "date-asc"
  | "name-asc"
  | "name-desc"
  | "year-desc"
  | "year-asc"
  | "rating-desc"
  | "rating-asc";

/**
 * Selection state for managing UI selection and pagination
 */
export interface SelectionState {
  selectedContentType: ContentType;
  selectedCategoryId: number | null;
  selectedItem: XtreamSelectionItem | null;
  page: number;
  limit: number;
  contentSortMode: XtreamCategorySortMode;
  categorySearchTerm: string;
  personSearchTitleKeys: string[];
  minRating: number | null;
  genreFilter: string | null;
  yearFilter: number | null;
  isLoadingDetails: boolean;
  detailsError: string | null;
}

/**
 * How many items a list shows at first, and how many more it adds each time
 * the viewer scrolls near the bottom. Lists scroll instead of paging.
 */
export const XTREAM_LIST_STEP = 100;

/**
 * Initial selection state
 */
const initialSelectionState: SelectionState = {
  selectedContentType: "vod",
  selectedCategoryId: null,
  selectedItem: null,
  page: 0,
  limit: XTREAM_LIST_STEP,
  contentSortMode: "date-desc",
  categorySearchTerm: "",
  personSearchTitleKeys: [],
  minRating: null,
  genreFilter: null,
  yearFilter: null,
  isLoadingDetails: false,
  detailsError: null,
};

interface XtreamSelectionCategory {
  readonly [key: string]: unknown;
  readonly category_name?: string;
  readonly category_id?: string | number;
  readonly id?: string | number;
  readonly name?: string;
  readonly type?: ContentType;
}

interface XtreamSelectionItem {
  readonly [key: string]: unknown;
  readonly added?: string;
  readonly category_id?: string | number;
  readonly episodes?: unknown;
  readonly id?: string | number;
  readonly info?:
    | {
        readonly actors?: string;
        readonly backdrop_path?: string[];
        readonly cast?: string;
        readonly country?: string;
        readonly cover?: string;
        readonly description?: string;
        readonly director?: string;
        readonly duration?: string;
        readonly episode_run_time?: number | string;
        readonly genre?: string;
        readonly movie_image?: string;
        readonly name?: string;
        readonly plot?: string;
        readonly rating?: number | string;
        readonly rating_imdb?: string;
        readonly rating_kinopoisk?: string;
        readonly releaseDate?: string;
        readonly releasedate?: string;
        readonly youtube_trailer?: string;
      }
    | []
    | null;
  readonly last_modified?: string;
  readonly movie_data?: {
    readonly name?: string;
  };
  readonly name?: string;
  readonly series_id?: string | number;
  readonly stream_id?: string | number;
  readonly title?: string;
  readonly xtream_id?: number;
}

type ParentSelectionStoreLike = {
  contentLoadStateByType?: () => Record<ContentType, XtreamContentLoadState>;
  isLoadingContent?: () => boolean;
  liveCategories?: () => XtreamSelectionCategory[];
  liveStreams?: () => XtreamSelectionItem[];
  serialCategories?: () => XtreamSelectionCategory[];
  serialStreams?: () => XtreamSelectionItem[];
  vodCategories?: () => XtreamSelectionCategory[];
  vodStreams?: () => XtreamSelectionItem[];
};

const parseRatingValue = (value: unknown): number | null => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/**
 * Numeric IMDb-style rating used for sorting/filtering. Mirrors the grid badge
 * (prefers `rating_imdb`, falls back to the generic `rating`), checking the
 * stream-list shape first and the nested `info` object as a fallback. Returns
 * null when no parseable rating exists.
 */
export const getNumericRating = (item: XtreamSelectionItem): number | null => {
  const info =
    item.info && !Array.isArray(item.info)
      ? (item.info as Record<string, unknown>)
      : null;
  const record = item as Record<string, unknown>;
  for (const field of ["rating_imdb", "rating"] as const) {
    const direct = parseRatingValue(record[field]);
    if (direct !== null) {
      return direct;
    }
    const nested = info ? parseRatingValue(info[field]) : null;
    if (nested !== null) {
      return nested;
    }
  }
  return null;
};

/**
 * Filter VOD/series items by a minimum IMDb rating. Unrated items are excluded
 * while a threshold is active.
 */
export const filterByMinRating = (
  items: XtreamSelectionItem[],
  minRating: number | null,
): XtreamSelectionItem[] => {
  if (minRating === null || minRating <= 0) {
    return items;
  }
  return items.filter((item) => {
    const rating = getNumericRating(item);
    return rating !== null && rating >= minRating;
  });
};

/**
 * Selection feature store for managing UI selection and pagination.
 * Handles:
 * - Content type selection (live, vod, series)
 * - Category selection
 * - Item selection
 * - Pagination (page, limit)
 */
export function withSelection() {
  return signalStoreFeature(
    withState<SelectionState>(initialSelectionState),

    withComputed((store) => {
      const getItemDate = (
        item: XtreamSelectionItem,
        categoryType: ContentType,
      ): number => {
        const value =
          categoryType === "series"
            ? (item.last_modified ?? item.added)
            : item.added;
        return parseInt(value ?? "", 10) || 0;
      };

      const sortByMode = (
        items: XtreamSelectionItem[],
        sortMode: XtreamCategorySortMode,
        categoryType: ContentType,
      ): XtreamSelectionItem[] => {
        return [...items].sort((a, b) => {
          if (sortMode === "date-desc") {
            return getItemDate(b, categoryType) - getItemDate(a, categoryType);
          }
          if (sortMode === "date-asc") {
            return getItemDate(a, categoryType) - getItemDate(b, categoryType);
          }

          if (sortMode === "year-desc" || sortMode === "year-asc") {
            const yearA = catalogYear(a);
            const yearB = catalogYear(b);
            if (yearA === null || yearB === null) {
              if (yearA !== yearB) {
                return yearA === null ? 1 : -1;
              }
            } else if (yearA !== yearB) {
              return sortMode === "year-desc" ? yearB - yearA : yearA - yearB;
            }
            const yearTitleA = a.title ?? a.name ?? "";
            const yearTitleB = b.title ?? b.name ?? "";
            return COLLATOR.compare(yearTitleA, yearTitleB);
          }

          if (sortMode === "rating-desc" || sortMode === "rating-asc") {
            const ratingA = getNumericRating(a);
            const ratingB = getNumericRating(b);
            // Unrated items always sink to the bottom, regardless
            // of sort direction.
            if (ratingA === null || ratingB === null) {
              if (ratingA !== ratingB) {
                return ratingA === null ? 1 : -1;
              }
            } else if (ratingA !== ratingB) {
              return sortMode === "rating-desc"
                ? ratingB - ratingA
                : ratingA - ratingB;
            }
            // Equal ratings (or both unrated): alphabetical tiebreak.
            const ratingTitleA = a.title ?? a.name ?? "";
            const ratingTitleB = b.title ?? b.name ?? "";
            return COLLATOR.compare(ratingTitleA, ratingTitleB);
          }

          const titleA = a.title ?? a.name ?? "";
          const titleB = b.title ?? b.name ?? "";
          const byName = COLLATOR.compare(titleA, titleB);
          return sortMode === "name-asc" ? byName : -byName;
        });
      };

      const filterBySearchTerm = (
        items: XtreamSelectionItem[],
        searchTerm: string,
        personTitleKeys: readonly string[],
      ): XtreamSelectionItem[] => {
        const normalized = searchTerm.trim().toLocaleLowerCase();
        if (!normalized) {
          return items;
        }
        const titleKeys = new Set(personTitleKeys);

        return items.filter((item) => {
          if (catalogSearchText(item).includes(normalized)) {
            return true;
          }
          const keys = normalizeTitleKeys(catalogTitle(item));
          return titleKeys.has(keys.exact) || titleKeys.has(keys.base);
        });
      };

      const filterByGenre = (
        items: XtreamSelectionItem[],
        genre: string | null,
      ): XtreamSelectionItem[] => {
        if (!genre) {
          return items;
        }
        return items.filter((item) =>
          catalogGenreValues(item).some(
            (value) => canonicalCatalogGenre(value) === canonicalCatalogGenre(genre),
          ),
        );
      };

      const filterByYear = (
        items: XtreamSelectionItem[],
        year: number | null,
      ): XtreamSelectionItem[] =>
        year === null
          ? items
          : items.filter((item) => catalogYear(item) === year);

      // Memoized sorted content - only recalculates when content/type changes
      const sortedContent = computed(() => {
        const categoryType = store.selectedContentType();
        const sortMode = store.contentSortMode();
        const storeAny = store as ParentSelectionStoreLike;
        const content =
          categoryType === "live"
            ? storeAny.liveStreams?.() || []
            : categoryType === "vod"
              ? storeAny.vodStreams?.() || []
              : storeAny.serialStreams?.() || [];

        if (categoryType === "vod" || categoryType === "series") {
          return sortByMode(content, sortMode, categoryType);
        }

        return sortByMode(content, "date-desc", categoryType);
      });

      // Per-type category item-count maps.
      // Each computed only recomputes when ITS streams array changes —
      // switching content tabs no longer triggers an O(n) full scan.
      const buildCountMap = (
        streams: XtreamSelectionItem[],
      ): Map<number, number> => {
        const countMap = new Map<number, number>();
        for (const item of streams) {
          const catId = Number(item.category_id);
          if (!isNaN(catId)) {
            countMap.set(catId, (countMap.get(catId) || 0) + 1);
          }
        }
        return countMap;
      };

      const liveItemCounts = computed(() =>
        buildCountMap(
          (store as ParentSelectionStoreLike).liveStreams?.() || [],
        ),
      );
      const vodItemCounts = computed(() =>
        buildCountMap((store as ParentSelectionStoreLike).vodStreams?.() || []),
      );
      const seriesItemCounts = computed(() =>
        buildCountMap(
          (store as ParentSelectionStoreLike).serialStreams?.() || [],
        ),
      );
      const selectedTypeContentState = computed(() => {
        const storeAny = store as ParentSelectionStoreLike;
        const selectedType = store.selectedContentType();
        return storeAny.contentLoadStateByType?.()?.[selectedType] ?? "idle";
      });
      const selectedTypeContentLoading = computed(
        () => selectedTypeContentState() === "loading",
      );
      const selectedTypeContentReady = computed(
        () => selectedTypeContentState() === "ready",
      );
      const selectedTypeCountsReady = computed(() =>
        selectedTypeContentReady(),
      );

      // Stable filter + sort intermediate.
      // Depends on category / search / sort — but NOT on page or limit.
      // This prevents re-sorting the full array on every page-navigation.
      const filteredAndSortedContent = computed(() => {
        const categoryId = store.selectedCategoryId();
        const categoryType = store.selectedContentType();
        const sortMode = store.contentSortMode();
        const searchTerm = store.categorySearchTerm();
        const personSearchTitleKeys = store.personSearchTitleKeys();
        const genreFilter = store.genreFilter();
        const yearFilter = store.yearFilter();

        const storeAny = store as ParentSelectionStoreLike;
        const content =
          categoryType === "live"
            ? storeAny.liveStreams?.() || []
            : categoryType === "vod"
              ? storeAny.vodStreams?.() || []
              : storeAny.serialStreams?.() || [];

        if (categoryType === "vod" || categoryType === "series") {
          const minRating = store.minRating();
          let filtered = categoryId
            ? content.filter((item) => Number(item.category_id) === categoryId)
            : sortedContent();

          filtered = filterBySearchTerm(
            filtered,
            searchTerm,
            personSearchTitleKeys,
          );
          filtered = filterByMinRating(filtered, minRating);
          filtered = filterByGenre(filtered, genreFilter);
          filtered = filterByYear(filtered, yearFilter);
          return categoryId ||
            searchTerm ||
            minRating ||
            genreFilter ||
            yearFilter
            ? sortByMode(filtered, sortMode, categoryType)
            : filtered;
        }

        if (!categoryId) {
          let filtered = filterBySearchTerm(
            sortedContent(),
            searchTerm,
            personSearchTitleKeys,
          );
          filtered = filterByGenre(filtered, genreFilter);
          return filterByYear(filtered, yearFilter);
        }

        const filtered = content.filter(
          (item) => Number(item.category_id) === categoryId,
        );
        let searched = filterBySearchTerm(
          filtered,
          searchTerm,
          personSearchTitleKeys,
        );
        searched = filterByGenre(searched, genreFilter);
        return filterByYear(searched, yearFilter);
      });

      const availableMetadataItems = computed(() => {
        const storeAny = store as ParentSelectionStoreLike;
        const type = store.selectedContentType();
        const categoryId = store.selectedCategoryId();
        const content =
          type === "live"
            ? storeAny.liveStreams?.() || []
            : type === "vod"
              ? storeAny.vodStreams?.() || []
              : storeAny.serialStreams?.() || [];
        return categoryId
          ? content.filter((item) => Number(item.category_id) === categoryId)
          : content;
      });

      return {
        /**
         * Get the selected category from the parent store's categories
         */
        getSelectedCategory: computed(() => {
          const categoryId = store.selectedCategoryId();
          if (!categoryId) {
            return {
              id: 0,
              name: "All Items",
              type: store.selectedContentType(),
            };
          }

          // Access parent store categories (from withContent)
          const storeAny = store as ParentSelectionStoreLike;
          const allCategories: XtreamSelectionCategory[] = [
            ...(storeAny.vodCategories?.() || []),
            ...(storeAny.liveCategories?.() || []),
            ...(storeAny.serialCategories?.() || []),
          ];

          return allCategories.find(
            (c) => c.id === categoryId || c.category_id === String(categoryId),
          );
        }),

        /**
         * Get the selected item by ID from content
         */
        getSelectedItemById: computed(() => {
          const categoryType = store.selectedContentType();
          const selectedItem = store.selectedItem();

          if (!selectedItem) return null;

          // Access parent store content (from withContent)
          const storeAny = store as ParentSelectionStoreLike;
          const content =
            categoryType === "live"
              ? storeAny.liveStreams?.() || []
              : categoryType === "vod"
                ? storeAny.vodStreams?.() || []
                : storeAny.serialStreams?.() || [];

          return content.find(
            (item) =>
              item.stream_id === selectedItem.stream_id ||
              item.id === selectedItem.id ||
              item.series_id === selectedItem.series_id,
          );
        }),

        /**
         * Get paginated content for the selected category.
         * Slices from the stable `filteredAndSortedContent` intermediate so
         * page navigation never triggers a full re-sort of the array.
         */
        getPaginatedContent: computed(() => {
          const start = store.page() * store.limit();
          return filteredAndSortedContent().slice(start, start + store.limit());
        }),

        /**
         * Get all items from the selected category (without pagination).
         * Reuses the `filteredAndSortedContent` intermediate to avoid
         * duplicating the filter+sort work already done for pagination.
         */
        selectItemsFromSelectedCategory: computed(() =>
          filteredAndSortedContent(),
        ),

        /**
         * Get total pages for the selected category.
         * Derives length from the shared `filteredAndSortedContent` intermediate.
         */
        getTotalPages: computed(() =>
          Math.ceil(filteredAndSortedContent().length / store.limit()),
        ),

        /**
         * Check if paginated content is loading
         */
        isPaginatedContentLoading: computed(() => selectedTypeContentLoading()),

        selectedTypeContentState,

        selectedTypeContentLoading,

        selectedTypeContentReady,

        selectedTypeCountsReady,

        /**
         * Memoized category item counts map.
         * Selects from per-type pre-computed maps so switching content tabs
         * is O(1) — no full array scan on every tab switch.
         */
        getCategoryItemCounts: computed(() => {
          const type = store.selectedContentType();
          return type === "live"
            ? liveItemCounts()
            : type === "vod"
              ? vodItemCounts()
              : seriesItemCounts();
        }),

        availableGenres: computed(() =>
          collectCatalogGenres(availableMetadataItems()),
        ),
        availableYears: computed(() =>
          collectCatalogYears(availableMetadataItems()),
        ),

        /**
         * Get categories for the currently selected content type
         */
        getCategoriesBySelectedType: computed(() => {
          const type = store.selectedContentType();

          // Access parent store categories (from withContent)
          const storeAny = store as ParentSelectionStoreLike;
          return type === "live"
            ? storeAny.liveCategories?.() || []
            : type === "vod"
              ? storeAny.vodCategories?.() || []
              : storeAny.serialCategories?.() || [];
        }),
      };
    }),

    withMethods((store) => ({
      /**
       * Set the content type (live, vod, series)
       */
      setSelectedContentType(type: ContentType): void {
        if (store.selectedContentType() === type) {
          return;
        }

        patchState(store, {
          selectedContentType: type,
          selectedCategoryId: null,
          page: 0,
          limit: XTREAM_LIST_STEP,
          categorySearchTerm: "",
          personSearchTitleKeys: [],
          minRating: null,
          genreFilter: null,
          yearFilter: null,
        });
      },

      /**
       * Set the selected category
       * Only resets page to 0 when category actually changes
       */
      setSelectedCategory(categoryId: number | null): void {
        const newCategoryId = categoryId !== null ? Number(categoryId) : null;
        const currentCategoryId = store.selectedCategoryId();

        // Only reset page if category actually changed
        if (currentCategoryId !== newCategoryId) {
          patchState(store, {
            selectedCategoryId: newCategoryId,
            page: 0,
            limit: XTREAM_LIST_STEP,
            categorySearchTerm: "",
            personSearchTitleKeys: [],
            // Clear the rating filter on category change too, mirroring
            // categorySearchTerm and setSelectedContentType — otherwise a
            // stale threshold stays silently applied in the new category.
            minRating: null,
            genreFilter: null,
            yearFilter: null,
          });
        }
      },

      /**
       * Set the selected item
       */
      setSelectedItem(item: XtreamSelectionItem | null): void {
        patchState(store, { selectedItem: item });
      },

      /**
       * Set the loading details state
       */
      setIsLoadingDetails(isLoading: boolean): void {
        patchState(store, { isLoadingDetails: isLoading });
      },

      /**
       * Set the details error state
       */
      setDetailsError(error: string | null): void {
        patchState(store, { detailsError: error });
      },

      /**
       * Set the current page
       */
      setPage(page: number): void {
        patchState(store, { page });
      },

      /**
       * Set the page limit (items per page)
       */
      setLimit(limit: number): void {
        patchState(store, {
          limit: Number.isFinite(limit) && limit > 0 ? limit : XTREAM_LIST_STEP,
        });
      },

      /**
       * Show the next batch of items in the current list. Called when the
       * viewer scrolls near the bottom; does nothing once everything shows.
       */
      showMoreItems(): void {
        const shown = (store.page() + 1) * store.limit();
        const total = store.selectItemsFromSelectedCategory().length;
        if (shown >= total) {
          return;
        }
        patchState(store, { page: 0, limit: shown + XTREAM_LIST_STEP });
      },

      /**
       * Set category content sort mode
       */
      setContentSortMode(mode: XtreamCategorySortMode): void {
        if (store.contentSortMode() === mode) {
          return;
        }
        patchState(store, {
          contentSortMode: mode,
          page: 0,
        });
      },

      /**
       * Set the minimum IMDb rating filter for VOD/series content.
       * A null or non-positive value clears the filter.
       */
      setMinRating(value: number | null): void {
        const normalized = value && value > 0 ? value : null;
        if (store.minRating() === normalized) {
          return;
        }
        patchState(store, {
          minRating: normalized,
          page: 0,
        });
      },

      setGenreFilter(value: string | null): void {
        const normalized = value?.trim() || null;
        if (store.genreFilter() === normalized) {
          return;
        }
        patchState(store, { genreFilter: normalized, page: 0 });
      },

      setYearFilter(value: number | null): void {
        const normalized = value && value > 0 ? value : null;
        if (store.yearFilter() === normalized) {
          return;
        }
        patchState(store, { yearFilter: normalized, page: 0 });
      },

      /**
       * Set selected category search term
       */
      setCategorySearchTerm(term: string): void {
        if (store.categorySearchTerm() === term) {
          return;
        }

        patchState(store, {
          categorySearchTerm: term,
          personSearchTitleKeys: [],
          page: 0,
        });
      },

      setPersonSearchTitleKeys(keys: readonly string[]): void {
        patchState(store, {
          personSearchTitleKeys: Array.from(new Set(keys)),
          page: 0,
        });
      },

      /**
       * Reset selection state
       */
      resetSelection(): void {
        patchState(store, {
          ...initialSelectionState,
        });
      },
    })),
  );
}
