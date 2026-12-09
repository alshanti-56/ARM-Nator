import { inject, Injectable } from "@angular/core";
import { MatSnackBar } from "@angular/material/snack-bar";
import { Router } from "@angular/router";
import { Actions, createEffect, ofType } from "@ngrx/effects";
import { Store } from "@ngrx/store";
import { StorageMap } from "@ngx-pwa/local-storage";
import { TranslateService } from "@ngx-translate/core";
import {
  filter,
  firstValueFrom,
  map,
  switchMap,
  tap,
  withLatestFrom,
} from "rxjs";
import {
  DataService,
  PlaylistsService,
  SettingsStore,
} from "@arm-nator/services";
import {
  OPEN_MPV_PLAYER,
  OPEN_VLC_PLAYER,
  Playlist,
  PlaylistMeta,
  STORE_KEY,
  VideoPlayer,
  Settings,
} from "@arm-nator/shared/interfaces";
import { ChannelActions, FavoritesActions, PlaylistActions } from "./actions";
import { selectActivePlaylistId, selectFavorites } from "./selectors";
import { shouldAutoLaunchExternalPlayer } from "./external-player-payload.util";

@Injectable({ providedIn: "any" })
export class PlaylistEffects {
  private actions$ = inject(Actions);
  private playlistsService = inject(PlaylistsService);
  private dataService = inject(DataService);
  private router = inject(Router);
  private snackBar = inject(MatSnackBar);
  private storage = inject(StorageMap);
  private store = inject(Store);
  private translate = inject(TranslateService);
  private settingsStore = inject(SettingsStore);

  updateFavorites$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(FavoritesActions.updateFavorites),
        withLatestFrom(
          this.store.select(selectFavorites),
          this.store.select(selectActivePlaylistId),
        ),
        filter(([, , playlistId]) => !!playlistId),
        switchMap(([, favorites, playlistId]) =>
          this.playlistsService.updateFavorites(playlistId, favorites),
        ),
        tap(() => {
          this.snackBar.open(
            this.translate.instant("CHANNELS.FAVORITES_UPDATED"),
            undefined,
            { duration: 2000 },
          );
        }),
      );
    },
    { dispatch: false },
  );

  setFavorites$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(FavoritesActions.setFavorites),
        withLatestFrom(this.store.select(selectActivePlaylistId)),
        filter(([, playlistId]) => !!playlistId),
        switchMap(([action, playlistId]) =>
          this.playlistsService.setFavorites(playlistId, action.channelIds),
        ),
      );
    },
    {
      dispatch: false,
    },
  );

  setActiveChannel$ = createEffect(() => {
    return this.actions$.pipe(
      ofType(ChannelActions.setActiveChannel),
      // Skip the effect entirely when channel is falsy
      filter((action) => !!action.channel),
      map((action) => {
        const { channel } = action;

        void window.electron
          ?.setUserAgent(
            channel.http?.["user-agent"],
            channel.http?.referrer,
            channel.url,
          )
          ?.catch((error: unknown) => {
            console.warn(
              "[PlaylistEffects] Failed to configure Electron request headers:",
              error,
            );
          });

        firstValueFrom(
          this.storage.get<Partial<Settings> | undefined>(STORE_KEY.Settings, {
            type: "object",
            properties: {},
          }),
        ).then((settings) => {
          if (!settings || Object.keys(settings).length === 0) {
            return;
          }

          if (
            shouldAutoLaunchExternalPlayer(
              settings,
              action.startPlayback,
              channel,
              VideoPlayer.MPV,
            )
          ) {
            this.dataService.sendIpcEvent(OPEN_MPV_PLAYER, {
              url: channel.url,
              title: channel.name ?? "",
              "user-agent": channel.http["user-agent"],
              referer: channel.http.referrer,
              origin: channel.http.origin,
            });
          } else if (
            shouldAutoLaunchExternalPlayer(
              settings,
              action.startPlayback,
              channel,
              VideoPlayer.VLC,
            )
          ) {
            this.dataService.sendIpcEvent(OPEN_VLC_PLAYER, {
              url: channel.url,
              title: channel.name ?? "",
              "user-agent": channel.http["user-agent"],
              referer: channel.http.referrer,
              origin: channel.http.origin,
            });
          }
        });

        return ChannelActions.setActiveChannelSuccess({
          channel: action.channel,
        });
      }),
    );
  });

  loadPlaylists$ = createEffect(() => {
    return this.actions$.pipe(
      ofType(PlaylistActions.loadPlaylists),
      switchMap(() =>
        this.playlistsService.getAllPlaylists().pipe(
          map((playlists) =>
            PlaylistActions.loadPlaylistsSuccess({
              playlists,
            }),
          ),
        ),
      ),
    );
  });

  removePlaylist$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(PlaylistActions.removePlaylist),
        switchMap(async (action) => {
          await firstValueFrom(
            this.playlistsService.deletePlaylist(action.playlistId),
          );
        }),
      );
    },
    { dispatch: false },
  );

  addPlaylist$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(PlaylistActions.addPlaylist),
        switchMap((action) => {
          return this.playlistsService
            .addPlaylist(action.playlist)
            .pipe(tap(() => this.navigateToPlaylist(action.playlist)));
        }),
      );
    },
    { dispatch: false },
  );

  updatePlaylistMeta$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(PlaylistActions.updatePlaylistMeta),
        switchMap((action) => {
          const playlistMeta = {
            ...(action.playlist as Partial<PlaylistMeta>),
            count: (action.playlist as Partial<PlaylistMeta>).count ?? 0,
          } as PlaylistMeta;
          return this.playlistsService.updatePlaylistMeta(playlistMeta);
        }),
      );
    },
    { dispatch: false },
  );

  updatePlaylistPositions$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(PlaylistActions.updatePlaylistPositions),
        switchMap((action) =>
          this.playlistsService.updatePlaylistPositions(action.positionUpdates),
        ),
      );
    },
    { dispatch: false },
  );

  addManyPlaylists$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(PlaylistActions.addManyPlaylists),
        switchMap((action) =>
          this.playlistsService.addManyPlaylists(action.playlists),
        ),
      );
    },
    { dispatch: false },
  );

  private navigateToPlaylist(playlist: Playlist): void {
    if (playlist.macAddress || playlist.portalUrl || playlist.isFullStalkerPortal) {
      void this.router.navigate(["/workspace", "stalker", playlist._id, "itv"]);
      return;
    }

    if (playlist.serverUrl) {
      void this.router.navigate(["/workspace", "xtreams", playlist._id]);
    }
  }
}
