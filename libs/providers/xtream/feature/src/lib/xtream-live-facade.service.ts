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
import { PORTAL_PLAYER } from "@arm-nator/providers/shared/util";
import {
  PORTAL_LIVE_FACADE,
  PortalLiveChannel,
  PortalLiveFacade,
  PortalLivePlayOptions,
} from "@arm-nator/providers/shared/util";
import {
  FavoritesService,
  XtreamStore,
  XtreamUrlService,
  buildXtreamSavedPlaybackHeaders,
  type XtreamCredentials,
  type XtreamPlaylistData,
} from "@arm-nator/providers/xtream/data-access";
import { ResolvedPortalPlayback, appPreferences } from "@arm-nator/shared/interfaces";

interface XtreamLiveRow {
  readonly category_id?: string | number;
  readonly name?: string;
  readonly poster_url?: string;
  readonly stream_icon?: string;
  readonly title?: string;
  readonly xtream_id: number;
}

/** Address state set by Home and other screens to open a channel on arrival. */
const OPEN_LIVE_ITEM_STATE = "openXtreamLiveItemId";

/** Connects Xtream live channels to the shared Live TV screen. */
@Injectable()
export class XtreamLiveFacadeService implements PortalLiveFacade {
  private readonly store = inject(XtreamStore);
  private readonly urls = inject(XtreamUrlService);
  private readonly favoritesService = inject(FavoritesService);
  private readonly portalPlayer = inject(PORTAL_PLAYER);
  private readonly translate = inject(TranslateService);
  private readonly favoriteIds = signal<ReadonlySet<number>>(new Set());
  private readonly pendingOpenItemId = signal<number | null>(null);
  private favoritesPlaylistId: string | null = null;

  readonly provider = "xtream" as const;
  readonly storageKeyPrefix = "xtream";
  readonly isLoading = this.store.selectedTypeContentLoading;

  readonly categoryTitle = computed(() => {
    const categoryId = this.store.selectedCategoryId();
    const category = categoryId
      ? this.store
          .getCategoriesBySelectedType()
          ?.find((entry) => (entry.category_id ?? entry.id) === categoryId)
      : undefined;
    return (
      category?.category_name ??
      category?.name ??
      this.translate.instant("CHANNELS.ALL_CHANNELS")
    );
  });

  readonly channels = computed<readonly PortalLiveChannel[]>(() =>
    (
      this.store.selectItemsFromSelectedCategory() as unknown as XtreamLiveRow[]
    ).map((row) => this.toChannel(row)),
  );

  readonly selectedChannelKey = computed(() => {
    if (this.store.selectedContentType() !== "live") return null;
    const item = this.store.selectedItem() as XtreamLiveRow | null;
    return item?.xtream_id ? String(item.xtream_id) : null;
  });

  constructor() {
    // Open the channel another screen asked for, once the channels are known.
    effect(() => {
      const pendingId = this.pendingOpenItemId();
      if (!pendingId || this.store.selectedContentType() !== "live") return;
      const rows = this.allLiveRows();
      if (rows.length === 0) return;
      untracked(() => {
        this.pendingOpenItemId.set(null);
        this.clearOpenItemState();
        const row = rows.find((entry) => Number(entry.xtream_id) === pendingId);
        if (!row) return;
        const queue = rows.map((entry) => this.toChannel(entry));
        this.play(this.toChannel(row), { startPlayback: true, queue });
      });
    });
  }

  initialize(
    categoryId: string | null,
    _sourceId: string | null,
    navigationState: Record<string, unknown> | null,
  ): void {
    const numericCategory = Number(categoryId);
    if (categoryId && Number.isFinite(numericCategory)) {
      this.store.setSelectedCategory(numericCategory);
    }
    const requested = Number(navigationState?.[OPEN_LIVE_ITEM_STATE]);
    if (Number.isFinite(requested) && requested > 0) {
      this.pendingOpenItemId.set(requested);
    }
    this.loadFavorites();
  }

  play(channel: PortalLiveChannel, options: PortalLivePlayOptions): void {
    const item = channel.source as XtreamLiveRow;
    const playlist = this.store.currentPlaylist();
    const streamUrl = this.store.constructStreamUrl(item);
    // Keep the category list in step with the channel that is playing.
    const categoryId = Number(item.category_id);
    if (Number.isFinite(categoryId) && categoryId > 0) {
      this.store.setSelectedCategory(categoryId);
    }
    this.store.setSelectedItem(item as unknown as Record<string, unknown>);

    const playback: ResolvedPortalPlayback = {
      streamUrl,
      userAgent: playlist?.userAgent,
      referer: playlist?.referrer,
      origin: playlist?.origin,
      title: channel.name,
      thumbnail: channel.logo ?? null,
      isLive: true,
      itemIdentity: playlist
        ? {
            sourceType: "xtream",
            playlistId: playlist.id,
            contentKind: "live",
            providerItemId: String(item.xtream_id),
          }
        : undefined,
      ...(playlist
        ? {
            recovery: this.urls.buildPlaybackRecoveryMetadata(
              this.credentials(playlist),
              playlist.id,
              streamUrl,
              {
                liveStreamId: Number(item.xtream_id),
                savedHeaders: buildXtreamSavedPlaybackHeaders(playlist),
              },
            ),
            requestPolicy: {
              accountRef: playlist.id,
              portalCredentials: true,
            },
          }
        : {}),
    };

    if (this.portalPlayer.isEmbeddedPlayer(true)) {
      const queue = options.queue;
      const index = queue.findIndex((entry) => entry.key === channel.key);
      void this.portalPlayer.openResolvedPlayback(playback, true, {
        canPrevious: index > 0,
        canNext: index >= 0 && index < queue.length - 1,
        onPrevious: () => {
          const previous = queue[index - 1];
          if (previous) this.play(previous, { ...options, startPlayback: true });
        },
        onNext: () => {
          const next = queue[index + 1];
          if (next) this.play(next, { ...options, startPlayback: true });
        },
      });
      return;
    }
    if (!options.startPlayback) return;
    void this.portalPlayer.openResolvedPlayback(
      playback,
      appPreferences.getItem("hideExternalInfoDialog") === "true",
    );
  }

  isFavorite(channel: PortalLiveChannel): boolean {
    return this.favoriteIds().has(Number(channel.key));
  }

  toggleFavorite(channel: PortalLiveChannel): void {
    const playlistId = this.store.currentPlaylist()?.id;
    const id = Number(channel.key);
    if (!playlistId || !Number.isFinite(id)) return;
    void this.store.toggleFavorite(id, playlistId, "live").then((enabled) => {
      this.favoriteIds.update((ids) => {
        const next = new Set(ids);
        if (enabled) next.add(id);
        else next.delete(id);
        return next;
      });
    });
  }

  private loadFavorites(): void {
    const playlistId = this.store.currentPlaylist()?.id;
    if (!playlistId || playlistId === this.favoritesPlaylistId) return;
    this.favoritesPlaylistId = playlistId;
    this.favoritesService.getFavorites(playlistId).subscribe((favorites) => {
      this.favoriteIds.set(
        new Set(
          favorites
            .filter((favorite) => favorite.type === "live" || !favorite.type)
            .map((favorite) => Number(favorite.xtream_id)),
        ),
      );
    });
  }

  private allLiveRows(): XtreamLiveRow[] {
    return this.store.liveStreams() as unknown as XtreamLiveRow[];
  }

  private toChannel(row: XtreamLiveRow): PortalLiveChannel {
    return {
      key: String(row.xtream_id),
      name: row.title ?? row.name ?? "",
      logo: row.stream_icon ?? row.poster_url,
      source: row,
    };
  }

  private credentials(playlist: XtreamPlaylistData): XtreamCredentials {
    return {
      serverUrl: playlist.serverUrl,
      username: playlist.username,
      password: playlist.password,
      playbackServerUrl: playlist.playbackServerUrl,
      allowedOutputFormats: playlist.allowedOutputFormats,
    };
  }

  private clearOpenItemState(): void {
    try {
      const state = (window.history.state ?? {}) as Record<string, unknown>;
      if (!(OPEN_LIVE_ITEM_STATE in state)) return;
      const nextState = { ...state };
      delete nextState[OPEN_LIVE_ITEM_STATE];
      delete nextState["openXtreamLiveTitle"];
      delete nextState["openXtreamLivePoster"];
      window.history.replaceState(nextState, document.title);
    } catch {
      // History state can be unavailable in restricted contexts.
    }
  }
}

export function provideXtreamLiveFacade(): Provider[] {
  return [
    XtreamLiveFacadeService,
    { provide: PORTAL_LIVE_FACADE, useExisting: XtreamLiveFacadeService },
  ];
}
