import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { MatCardModule } from "@angular/material/card";
import { MatIcon } from "@angular/material/icon";
import { MatPaginatorModule, PageEvent } from "@angular/material/paginator";
import { MatTooltip } from "@angular/material/tooltip";
import { TranslatePipe } from "@ngx-translate/core";
import { applyChannelNameStrip } from "@arm-nator/providers/shared/util";
import {
  catalogGenre,
  catalogYear,
} from "@arm-nator/shared/interfaces";
import { SettingsStore } from "@arm-nator/services";
import {
  ProgressCapsuleComponent,
  WatchedBadgeComponent,
} from "@arm-nator/ui/components";
import { PlaylistErrorViewComponent } from "../playlist-error-view/playlist-error-view.component";
import { GridReflowMotionDirective } from "./grid-reflow-motion.directive";

interface GridListItem {
  id?: number | string;
  is_series?: number | string | boolean;
  xtream_id?: number | string;
  series_id?: number | string;
  stream_id?: number | string;
  category_id?: number | string;
  poster_url?: string;
  cover?: string;
  stream_icon?: string;
  title?: string;
  o_name?: string;
  name?: string;
  rating?: string | number;
  rating_imdb?: string | number;
  progress?: number;
  isWatched?: boolean;
  hasSeriesProgress?: boolean;
  [key: string]: unknown;
}

export function formatGridRating(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value.toFixed(1);
  }

  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }

  const numericRating = Number.parseFloat(trimmed);
  return Number.isFinite(numericRating) ? numericRating.toFixed(1) : trimmed;
}

export function resolveGridRating(
  item: Pick<GridListItem, "rating" | "rating_imdb">,
): string | undefined {
  return formatGridRating(item.rating_imdb) ?? formatGridRating(item.rating);
}

const BLANK_ARTWORK_URL_PATTERN =
  /(^|\/)blank-icon\.(?:png|jpe?g|webp|gif|svg)(?:[?#].*)?$/i;

function normalizeArtworkUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim();

  if (!trimmed || BLANK_ARTWORK_URL_PATTERN.test(trimmed)) {
    return undefined;
  }

  return trimmed;
}

@Component({
  selector: "app-grid-list",
  template: `<div class="grid-list__grid" gridReflowMotion>
      @if (isLoading()) {
        @for (row of skeletonRows(); track row) {
          <div class="grid-skeleton-card" aria-hidden="true">
            <div class="grid-skeleton-thumb">
              <span class="grid-skeleton-badge"></span>
            </div>
            <div class="grid-skeleton-title">
              <span
                class="grid-skeleton-line grid-skeleton-line--primary"
              ></span>
              <span
                class="grid-skeleton-line grid-skeleton-line--secondary"
              ></span>
            </div>
          </div>
        }
      } @else {
        @for (item of items(); track $index) {
          @let i = $any(item);
          <div
            class="grid-card-motion"
            data-grid-card
            [attr.data-grid-key]="gridItemKey(i, $index)"
          >
            <mat-card
              [class.grid-card--logo]="variant() === 'logo'"
              (click)="itemClicked.emit(item)"
            >
              @let poster = resolvePoster(i);
              <div class="card-thumbnail-container">
                @if (poster && !hasArtworkFailed(poster)) {
                  <img
                    class="stream-icon fade-in-image"
                    [src]="poster"
                    (load)="onImageLoad($event)"
                    (error)="onImageError($event, poster)"
                    loading="lazy"
                    alt="logo"
                  />
                } @else if (shouldRenderArtworkPlaceholder(poster)) {
                  <div class="stream-icon-placeholder" aria-hidden="true">
                    <mat-icon>{{ getPlaceholderIcon() }}</mat-icon>
                  </div>
                } @else {
                  <img
                    class="stream-icon fade-in-image"
                    src="./assets/images/default-poster.png"
                    (load)="onImageLoad($event)"
                    loading="lazy"
                    alt="logo"
                  />
                }
                @if (i.progress && i.progress > 0) {
                  <app-progress-capsule [progress]="i.progress" [isWatched]="i.isWatched ?? false" />
                }
                @if (i.isWatched) {
                  <app-watched-badge [isWatched]="true" icon="check_circle" />
                } @else if (i.hasSeriesProgress) {
                  <app-watched-badge
                    [isWatched]="true"
                    icon="remove_red_eye"
                  />
                }
              </div>
              @let rating = resolvePosterRating(i);
              @let posterYear =
                type() === "vod" || type() === "series" ? resolveYear(i) : null;
              @if (rating || posterYear) {
                <div class="poster-facts">
                  @if (rating) {
                    <span
                      class="rating"
                      [matTooltip]="'XTREAM.IMDB_RATING' | translate"
                    >
                      <mat-icon>star</mat-icon>{{ rating }}
                    </span>
                  }
                  @if (posterYear) {
                    <span class="year">{{ posterYear }}</span>
                  }
                </div>
              }
              <mat-card-actions>
                <div class="title">
                  {{ channelTitle(i) }}
                </div>
                @if (type() === "vod" || type() === "series") {
                  @let genre = resolveGenre(i);
                  @if (genre) {
                    <div class="metadata" [title]="genre">
                      <span>{{ genre }}</span>
                    </div>
                  }
                }
              </mat-card-actions>
            </mat-card>
          </div>
        } @empty {
          <div class="grid-empty-state">
            @if (hasActiveSearch()) {
              <app-playlist-error-view
                [title]="
                  'PORTALS.SEARCH_VIEW.NO_RESULTS_FOR'
                    | translate: { term: searchTerm() }
                "
                [description]="
                  'PORTALS.EMPTY_LIST_VIEW.NO_SEARCH_RESULTS' | translate
                "
                [showActionButtons]="false"
                [viewType]="'NO_SEARCH_RESULTS'"
              />
            } @else {
              <app-playlist-error-view
                [title]="'PORTALS.ERROR_VIEW.EMPTY_CATEGORY.TITLE' | translate"
                [description]="
                  'PORTALS.ERROR_VIEW.EMPTY_CATEGORY.DESCRIPTION' | translate
                "
                [showActionButtons]="false"
                [viewType]="'EMPTY_CATEGORY'"
              />
            }
          </div>
        }
      }
    </div>
    @if (showPaginator() && items().length > 0) {
      <mat-paginator
        [pageIndex]="pageIndex()"
        [length]="totalPages() * limit()"
        [pageSize]="limit()"
        [pageSizeOptions]="pageSizeOptions()"
        (page)="pageChange.emit($event)"
        aria-label="Select page"
      />
    } `,
  styleUrl: "./grid-list.component.scss",
  imports: [
    TranslatePipe,
    PlaylistErrorViewComponent,
    MatCardModule,
    MatIcon,
    MatTooltip,
    MatPaginatorModule,
    ProgressCapsuleComponent,
    WatchedBadgeComponent,
    GridReflowMotionDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GridListComponent {
  private readonly failedArtworkUrls = signal<ReadonlySet<string>>(new Set());
  private readonly retriedArtworkUrls = signal<ReadonlySet<string>>(new Set());
  private readonly settingsStore = inject(SettingsStore);

  readonly items = input<GridListItem[]>([]);
  readonly isLoading = input<boolean>(false);
  readonly showPaginator = input(true);
  readonly searchTerm = input<string>("");
  readonly itemClicked = output<GridListItem>();
  readonly pageChange = output<PageEvent>();

  readonly pageIndex = input<number>(0);
  readonly totalPages = input<number>(0);
  readonly limit = input<number>(25);
  readonly pageSizeOptions = input<number[]>([]);
  readonly variant = input<"poster" | "logo">("poster");
  readonly type = input<"vod" | "series" | "live" | string>("");

  protected readonly resolveRating = resolveGridRating;
  /** A rating of 0 means the source has no rating; don't show "0.0". */
  protected readonly resolvePosterRating = (
    item: GridListItem,
  ): string | undefined => {
    const rating = resolveGridRating(item);
    return rating && Number.parseFloat(rating) === 0 ? undefined : rating;
  };
  protected readonly resolveYear = (item: GridListItem): number | null =>
    catalogYear(item);
  protected readonly resolveGenre = (item: GridListItem): string | undefined =>
    catalogGenre(item);
  protected readonly resolvePoster = (item: GridListItem): string | undefined =>
    normalizeArtworkUrl(item.poster_url) ??
    normalizeArtworkUrl(item.cover) ??
    normalizeArtworkUrl(item.stream_icon);
  protected readonly hasActiveSearch = computed(
    () => (this.searchTerm() ?? "").trim().length > 0,
  );
  /** Prefix stripping applies to channel grids only, never VOD/series. */
  private readonly isLiveGrid = computed(() =>
    ["live", "itv", "radio"].includes(this.type()),
  );
  protected readonly channelTitle = (item: GridListItem): string => {
    const raw = item.title ?? item.o_name ?? item.name ?? "";
    const stripped = applyChannelNameStrip(
      raw,
      this.isLiveGrid() && this.settingsStore.stripCountryPrefix?.(),
    );
    return stripped || "No name";
  };

  protected readonly gridItemKey = (
    item: GridListItem,
    index: number,
  ): string => {
    const identity =
      item.id ?? item.xtream_id ?? item.stream_id ?? item.series_id ?? "item";
    return `${String(identity)}-${index}`;
  };

  readonly skeletonRows = computed(() => {
    const preferredCount = this.limit() ?? 12;
    const count = Math.max(8, Math.min(18, preferredCount));
    return Array.from({ length: count }, (_, index) => index);
  });

  protected hasArtworkFailed(poster: string): boolean {
    return this.failedArtworkUrls().has(poster);
  }

  protected shouldRenderArtworkPlaceholder(
    poster: string | undefined,
  ): boolean {
    return (
      this.usesArtworkPlaceholder() &&
      (!poster || this.hasArtworkFailed(poster))
    );
  }

  protected getPlaceholderIcon(): string {
    switch (this.type()) {
      case "live":
        return "live_tv";
      case "series":
        return "tv";
      default:
        return "movie";
    }
  }

  protected onImageLoad(event: Event): void {
    (event.target as HTMLImageElement | null)?.classList.add("is-loaded");
  }

  protected onImageError(event: Event, poster: string): void {
    if (this.usesArtworkPlaceholder()) {
      const image = event.target as HTMLImageElement | null;
      if (image && !this.retriedArtworkUrls().has(poster)) {
        this.retriedArtworkUrls.update((retriedUrls) => {
          const nextRetriedUrls = new Set(retriedUrls);
          nextRetriedUrls.add(poster);
          return nextRetriedUrls;
        });
        const separator = poster.includes("?") ? "&" : "?";
        image.src = `${poster}${separator}arm_nator_retry=${Date.now()}`;
        return;
      }

      this.failedArtworkUrls.update((failedUrls) => {
        const nextFailedUrls = new Set(failedUrls);
        nextFailedUrls.add(poster);

        return nextFailedUrls;
      });
      (event.target as HTMLImageElement | null)?.style.setProperty(
        "display",
        "none",
      );
      return;
    }

    (event.target as HTMLImageElement).src =
      "./assets/images/default-poster.png";
  }

  private usesArtworkPlaceholder(): boolean {
    return this.variant() === "logo" || this.type() === "live";
  }
}
