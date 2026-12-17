import { withPlaybackIntent } from "@arm-nator/player/core";
import {
  Injectable,
  Provider,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from "@angular/core";
import { TranslateService } from "@ngx-translate/core";
import {
  PORTAL_LIVE_FACADE,
  PORTAL_PLAYER,
  PortalLiveChannel,
  PortalLiveFacade,
  PortalLivePlayOptions,
} from "@arm-nator/providers/shared/util";
import {
  StalkerCatalogRow,
  StalkerFavoritesService,
  StalkerStore,
} from "@arm-nator/providers/stalker/data-access";
import { readStalkerDiscoveryLiveSelection } from "@arm-nator/shared/interfaces";
import { createStalkerPlaybackRecoveryContext } from "./stalker-playback-recovery";
import { stalkerRowArtwork, stalkerRowTitle } from "./stalker-artwork";

/** Address state set by Home to open a Stalker channel on arrival. */
const DISCOVERY_SELECTION_STATE = "openStalkerDiscoveryItem";

/**
 * Connects Stalker live channels to the shared Live TV screen.
 *
 * Stalker portals hand out every channel in one request and the categories
 * are filtered here, so changing category is instant. Each play asks the
 * portal for a fresh stream link.
 */
@Injectable()
export class StalkerLiveFacadeService implements PortalLiveFacade {
  private readonly store = inject(StalkerStore);
  private readonly favorites = inject(StalkerFavoritesService);
  private readonly portalPlayer = inject(PORTAL_PLAYER);
  private readonly translate = inject(TranslateService);
  private readonly pendingSelection = signal<{
    playlistId: string;
    row: StalkerCatalogRow;
  } | null>(null);
  private playRequestVersion = 0;

  readonly provider = "stalker" as const;
  readonly storageKeyPrefix = "stalker";
  readonly loadError = this.store.loadError;
  readonly playbackError = signal<string | null>(null);
  readonly isLoading = this.store.isPaginatedContentLoading;

  private readonly isActive = computed(
    () => this.store.selectedContentType() === "itv",
  );

  readonly categoryTitle = computed(() => {
    const selected = this.store.selectedCategoryId();
    if (!selected || selected === "*") {
      return this.translate.instant("CHANNELS.ALL_CHANNELS");
    }
    return (
      this.store
        .getCategoryResource()
        .find((category) => String(category.category_id) === String(selected))
        ?.category_name ?? this.translate.instant("STALKER.CATEGORY")
    );
  });

  readonly channels = computed<readonly PortalLiveChannel[]>(() => {
    if (!this.isActive()) return [];
    const category = this.store.selectedCategoryId();
    const portalUrl = this.store.currentPlaylist()?.portalUrl;
    return this.store
      .getPaginatedContent()
      .filter((row) => {
        if (!category || category === "*") return true;
        const rowCategory = String(
          row.tv_genre_id ?? row.category_id ?? row["genre_id"] ?? "",
        );
        return rowCategory === category;
      })
      .map((row) => ({
        key: String(row.id ?? row.stream_id ?? ""),
        name: stalkerRowTitle(row),
        logo: stalkerRowArtwork(row, portalUrl),
        source: row,
      }));
  });

  readonly selectedChannelKey = computed(() => {
    if (!this.isActive()) return null;
    const item = this.store.selectedItem();
    return item ? String(item.id ?? item.stream_id ?? "") : null;
  });

  constructor() {
    // The portal resolves asynchronously when a workspace route opens; load
    // the channels once its details are known.
    effect(() => {
      if (this.store.currentPlaylist() && this.isActive()) {
        untracked(() => this.store.preloadItvChannels());
      }
    });

    // Play the channel another screen (such as Home) asked for.
    effect(() => {
      const selection = this.pendingSelection();
      const playlist = this.store.currentPlaylist();
      if (!selection || playlist?._id !== selection.playlistId || !this.isActive()) {
        return;
      }
      untracked(() => {
        this.pendingSelection.set(null);
        clearDiscoverySelectionState();
        const channel = this.toChannel(selection.row);
        void this.playChannel(channel, this.channels(), false);
      });
    });
  }

  initialize(
    categoryId: string | null,
    sourceId: string | null,
    navigationState: Record<string, unknown> | null,
  ): void {
    this.store.setSelectedContentType("itv");
    this.store.setSelectedCategory(
      categoryId && categoryId !== "*" ? categoryId : null,
    );
    this.store.preloadItvChannels();
    this.playbackError.set(null);
    // Only a channel that belongs to the source in the address is opened.
    const row = sourceId
      ? readStalkerDiscoveryLiveSelection(navigationState, sourceId)
      : null;
    if (row && sourceId) {
      this.pendingSelection.set({
        playlistId: sourceId,
        row: row as StalkerCatalogRow,
      });
    }
  }

  play(channel: PortalLiveChannel, options: PortalLivePlayOptions): void {
    void this.playChannel(channel, options.queue, false);
  }

  isFavorite(channel: PortalLiveChannel): boolean {
    return this.favorites.isFavorite("itv", channel.source as StalkerCatalogRow);
  }

  toggleFavorite(channel: PortalLiveChannel): void {
    void this.favorites.toggle("itv", channel.source as StalkerCatalogRow);
  }

  private async playChannel(
    channel: PortalLiveChannel,
    queue: readonly PortalLiveChannel[],
    refreshBeforePlayback: boolean,
    retrySignal?: AbortSignal,
  ): Promise<void> {
    return withPlaybackIntent(this.portalPlayer, async () => {
      const requestVersion = ++this.playRequestVersion;
      const playlist = this.store.currentPlaylist();
      const source = channel.source as StalkerCatalogRow;
      // Many portals put a short-lived token in the channel row; a retry
      // re-reads the row first so it does not replay an expired link.
      const row = refreshBeforePlayback
        ? ((await this.store.refreshItvChannel(source)) ?? source)
        : source;
      const isStale = () =>
        retrySignal?.aborted || requestVersion !== this.playRequestVersion;
      if (isStale()) return;
      this.store.setSelectedItem(row);
      this.playbackError.set(null);

      try {
        const playback = await this.store.resolveItvPlayback(
          row,
          false,
          retrySignal,
          { playlist, selectedContentType: "itv" },
        );
        if (isStale()) return;
        const index = queue.findIndex((entry) => entry.key === channel.key);
        const playable = { ...channel, source: row };
        await this.portalPlayer.openResolvedPlayback(playback, true, {
          ...createStalkerPlaybackRecoveryContext(playback, ({ signal }) =>
            this.store.resolveItvPlayback(row, false, signal, {
              playlist,
              selectedContentType: "itv",
            }),
          ),
          canPrevious: index > 0,
          canNext: index >= 0 && index < queue.length - 1,
          onPrevious: () => {
            const previous = queue[index - 1];
            if (previous) void this.playChannel(previous, queue, false);
          },
          onNext: () => {
            const next = queue[index + 1];
            if (next) void this.playChannel(next, queue, false);
          },
          onRetry: (signal) => this.playChannel(playable, queue, true, signal),
        });
      } catch (cause) {
        if (isStale()) return;
        this.playbackError.set(
          cause instanceof Error
            ? cause.message
            : this.translate.instant("STALKER.UNABLE_TO_PLAY"),
        );
      }
    });
  }

  private toChannel(row: StalkerCatalogRow): PortalLiveChannel {
    return {
      key: String(row.id ?? row.stream_id ?? ""),
      name: stalkerRowTitle(row),
      logo: stalkerRowArtwork(row, this.store.currentPlaylist()?.portalUrl),
      source: row,
    };
  }
}

/** Forget the Home selection so returning to this screen does not replay it. */
function clearDiscoverySelectionState(): void {
  try {
    const state = (window.history.state ?? {}) as Record<string, unknown>;
    if (!(DISCOVERY_SELECTION_STATE in state)) return;
    const nextState = { ...state };
    delete nextState[DISCOVERY_SELECTION_STATE];
    window.history.replaceState(nextState, document.title);
  } catch {
    // History state can be unavailable in restricted contexts.
  }
}

export function provideStalkerLiveFacade(): Provider[] {
  return [
    StalkerLiveFacadeService,
    { provide: PORTAL_LIVE_FACADE, useExisting: StalkerLiveFacadeService },
  ];
}
