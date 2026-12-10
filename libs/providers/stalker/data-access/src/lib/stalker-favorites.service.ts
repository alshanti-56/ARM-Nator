import { computed, inject, Injectable } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { selectAllPlaylistsMeta } from '@arm-nator/providers/shared/playlist-state';
import { PlaylistsService } from '@arm-nator/services';
import type { Playlist } from '@arm-nator/shared/interfaces';
import { StalkerStore, type StalkerCatalogRow } from './stalker.store';
import {
    buildStalkerFavorite,
    isStalkerFavoriteRecord,
    matchesStalkerFavorite,
    stalkerFavoriteStoredId,
    type StalkerFavoriteKind,
    type StalkerFavoriteRecord,
} from './stalker-favorites';
import { dispatchStalkerPlaylistMetaUpdate } from './stores/utils/stalker-collection-persistence.utils';

/**
 * Favorites for the open Stalker portal. They live in the portal's saved
 * favorites, the same list the main Favorites page reads.
 */
@Injectable({ providedIn: 'root' })
export class StalkerFavoritesService {
    private readonly stalkerStore = inject(StalkerStore);
    private readonly playlists = inject(PlaylistsService);
    private readonly ngrxStore = inject(Store);
    private readonly snackBar = inject(MatSnackBar);
    private readonly translate = inject(TranslateService);
    private readonly allPlaylists = this.ngrxStore.selectSignal(
        selectAllPlaylistsMeta,
    );
    private readonly pending = new Set<string>();

    readonly favorites = computed<StalkerFavoriteRecord[]>(() => {
        const playlistId = this.stalkerStore.currentPlaylist()?._id;
        if (!playlistId) return [];
        const playlist = this.allPlaylists().find(
            (entry) => entry._id === playlistId,
        );
        return (playlist?.favorites ?? []).filter(isStalkerFavoriteRecord);
    });

    isFavorite(
        kind: StalkerFavoriteKind,
        row: StalkerCatalogRow | null | undefined,
    ): boolean {
        if (!row) return false;
        return this.favorites().some((favorite) =>
            matchesStalkerFavorite(favorite, kind, row),
        );
    }

    async toggle(
        kind: StalkerFavoriteKind,
        row: StalkerCatalogRow | null | undefined,
    ): Promise<void> {
        const playlistId = this.stalkerStore.currentPlaylist()?._id;
        if (!playlistId || !row) return;
        const existing = this.favorites().find((favorite) =>
            matchesStalkerFavorite(favorite, kind, row),
        );
        const lockKey = `${playlistId}:${kind}:${String(row.id ?? '')}`;
        if (this.pending.has(lockKey)) return;
        this.pending.add(lockKey);
        try {
            const updated: Playlist | null = await firstValueFrom<Playlist | null>(
                existing
                    ? this.playlists.removeFromPortalFavorites(
                          playlistId,
                          stalkerFavoriteStoredId(existing),
                      )
                    : this.playlists.addPortalFavorite(
                          playlistId,
                          buildStalkerFavorite(kind, row),
                      ),
            );
            if (!updated) return;
            dispatchStalkerPlaylistMetaUpdate(this.ngrxStore, playlistId, {
                favorites: updated.favorites,
            });
            this.snackBar.open(
                this.translate.instant(
                    existing
                        ? 'PORTALS.REMOVED_FROM_FAVORITES'
                        : 'PORTALS.ADDED_TO_FAVORITES',
                ),
                undefined,
                { duration: 1000 },
            );
        } finally {
            this.pending.delete(lockKey);
        }
    }
}
