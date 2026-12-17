import { appPreferences } from "@arm-nator/shared/interfaces";
import { ScrollingModule, CdkVirtualScrollViewport } from "@angular/cdk/scrolling";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { ActivatedRoute, NavigationEnd, Router } from "@angular/router";
import { TranslatePipe } from "@ngx-translate/core";
import { filter } from "rxjs";
import {
  GridListComponent,
  PlaylistErrorViewComponent,
} from "@arm-nator/providers/shared/ui";
import {
  PORTAL_LIVE_FACADE,
  PortalChannelSortMode,
  PortalLiveChannel,
  getPortalChannelSortModeLabel,
  isWorkspaceLayoutRoute,
  persistPortalChannelSortMode,
  queryParamSignal,
  restorePortalChannelSortMode,
  sortPortalChannelItems,
} from "@arm-nator/providers/shared/util";
import { SettingsStore } from "@arm-nator/services";
import {
  ChannelListItemComponent,
  ChannelListSkeletonComponent,
} from "@arm-nator/ui/components";

type LiveViewMode = "grid" | "list";

/** Logos shown before the viewer scrolls; each scroll step adds this many. */
const GRID_RENDER_STEP = 120;

interface LiveGridItem {
  readonly [key: string]: unknown;
  readonly id: string;
  readonly title: string;
  readonly stream_icon?: string;
}

/**
 * The Live TV screen for every source. The source (Xtream, Stalker) only
 * supplies its channels and how to play them, through PORTAL_LIVE_FACADE.
 */
@Component({
  selector: "app-portal-live-view",
  templateUrl: "./portal-live-view.component.html",
  styleUrls: ["./portal-live-view.component.scss"],
  imports: [
    ChannelListItemComponent,
    ChannelListSkeletonComponent,
    GridListComponent,
    MatButtonModule,
    MatIcon,
    MatMenuModule,
    MatTooltipModule,
    PlaylistErrorViewComponent,
    ScrollingModule,
    TranslatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PortalLiveViewComponent {
  readonly live = inject(PORTAL_LIVE_FACADE);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly settingsStore = inject(SettingsStore);
  private readonly sortStorageKey = `${this.live.storageKeyPrefix}-live-channel-sort-mode`;
  private readonly viewStorageKey = `${this.live.storageKeyPrefix}-live-view-mode`;

  readonly viewport = viewChild(CdkVirtualScrollViewport);
  readonly sortMode = signal<PortalChannelSortMode>(
    restorePortalChannelSortMode(this.sortStorageKey),
  );
  readonly viewMode = signal<LiveViewMode>(
    appPreferences.getItem(this.viewStorageKey) === "list" ? "list" : "grid",
  );
  readonly gridLimit = signal(GRID_RENDER_STEP);
  readonly sortLabel = computed(() =>
    getPortalChannelSortModeLabel(this.sortMode()),
  );

  private readonly routeSearchTerm = queryParamSignal(this.route, "q", (value) =>
    (value ?? "").trim(),
  );
  readonly searchTerm = computed(() =>
    isWorkspaceLayoutRoute(this.route) ? this.routeSearchTerm() : "",
  );

  /** Channels in the order shown on screen, after sort and search. */
  readonly visibleChannels = computed<readonly PortalLiveChannel[]>(() => {
    const term = this.searchTerm().toLowerCase();
    const sorted = sortPortalChannelItems(
      this.live.channels(),
      this.sortMode(),
      (channel) => channel.name,
    );
    return term
      ? sorted.filter((channel) => channel.name.toLowerCase().includes(term))
      : sorted;
  });
  readonly gridItems = computed<LiveGridItem[]>(() =>
    this.visibleChannels()
      .slice(0, this.gridLimit())
      .map((channel) => ({
        id: channel.key,
        title: channel.name,
        stream_icon: channel.logo,
      })),
  );
  readonly subtitle = computed(() => {
    const count = this.visibleChannels().length;
    return `${count} ${count === 1 ? "channel" : "channels"}`;
  });
  readonly isLoading = computed(
    () => this.live.isLoading() && this.live.channels().length === 0,
  );
  readonly loadError = computed(() => this.live.loadError?.() ?? null);
  readonly playbackError = computed(() => this.live.playbackError?.() ?? null);

  constructor() {
    const initialize = () =>
      this.live.initialize(
        this.route.snapshot.paramMap.get("categoryId"),
        this.sourceId(),
        (this.router.currentNavigation()?.extras.state ??
          window.history.state ??
          null) as Record<string, unknown> | null,
      );
    initialize();
    // The screen is reused when only the category or the address state
    // changes (for example, opening a channel from Home).
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(initialize);

    effect(() => {
      this.live.channels();
      this.searchTerm();
      untracked(() => this.gridLimit.set(GRID_RENDER_STEP));
    });

    // Bring the playing channel into view in the list.
    effect(() => {
      const key = this.live.selectedChannelKey();
      const viewport = this.viewport();
      if (!viewport || !key) return;
      const index = untracked(this.visibleChannels).findIndex(
        (channel) => channel.key === key,
      );
      if (index >= 0) viewport.scrollToIndex(index, "smooth");
    });
  }

  /** The source named in the address, e.g. /workspace/stalker/:id/itv. */
  private sourceId(): string | null {
    for (const route of [...this.route.pathFromRoot].reverse()) {
      const id = route.snapshot.paramMap.get("id");
      if (id) return id;
    }
    return null;
  }

  setSortMode(mode: PortalChannelSortMode): void {
    this.sortMode.set(mode);
    persistPortalChannelSortMode(this.sortStorageKey, mode);
  }

  setViewMode(mode: LiveViewMode): void {
    this.viewMode.set(mode);
    appPreferences.setItem(this.viewStorageKey, mode);
  }

  play(
    channel: PortalLiveChannel,
    startPlayback = !this.settingsStore.openStreamOnDoubleClick(),
  ): void {
    this.live.play(channel, {
      startPlayback,
      queue: this.visibleChannels(),
    });
  }

  playGridItem(item: unknown): void {
    const key = (item as LiveGridItem).id;
    const channel = this.visibleChannels().find((entry) => entry.key === key);
    if (channel) this.play(channel);
  }

  toggleFavorite(event: Event, channel: PortalLiveChannel): void {
    event.stopPropagation();
    this.live.toggleFavorite(channel);
  }

  onGridScroll(event: Event): void {
    const grid = event.target as HTMLElement | null;
    if (!grid) return;
    const remaining = grid.scrollHeight - grid.scrollTop - grid.clientHeight;
    if (
      remaining < grid.clientHeight &&
      this.gridLimit() < this.visibleChannels().length
    ) {
      this.gridLimit.update((limit) => limit + GRID_RENDER_STEP);
    }
  }

  trackByKey(_index: number, channel: PortalLiveChannel): string {
    return channel.key;
  }
}
