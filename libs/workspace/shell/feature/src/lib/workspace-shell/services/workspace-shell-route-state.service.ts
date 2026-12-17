import {
  computed,
  DestroyRef,
  inject,
  Injectable,
  signal,
} from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router } from "@angular/router";
import { Store } from "@ngrx/store";
import { TranslateService } from "@ngx-translate/core";
import { filter, startWith } from "rxjs";
import { PlaylistContextFacade } from "@arm-nator/providers/shared/playlist-util";
import {
  buildPortalRailLinks,
  PortalRailLink,
} from "@arm-nator/providers/shared/util";
import { selectAllPlaylistsMeta } from "@arm-nator/providers/shared/playlist-state";
import { RuntimeCapabilitiesService } from "@arm-nator/services";
import {
  parseWorkspaceShellRoute,
  WorkspacePortalContext,
  WorkspaceStartupPreferencesService,
} from "@arm-nator/workspace/shell/util";
import { getProviderFromPlaylist } from "./helpers/workspace-shell-route-utils";
import { translateRailLinks } from "./helpers/workspace-shell-search-labels";

@Injectable()
export class WorkspaceShellRouteStateService {
  private readonly router = inject(Router);
  private readonly store = inject(Store);
  private readonly playlistContext = inject(PlaylistContextFacade);
  private readonly startupPreferences = inject(
    WorkspaceStartupPreferencesService,
  );
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly runtime = inject(RuntimeCapabilitiesService);

  private readonly languageTick = toSignal(
    this.translate.onLangChange.pipe(startWith(null)),
    { initialValue: null },
  );

  readonly activePlaylist = this.playlistContext.activePlaylist;
  readonly playlists = this.store.selectSignal(selectAllPlaylistsMeta);
  readonly hasNoPlaylists = computed(() => this.playlists().length === 0);

  readonly currentUrl = signal(this.router.url);
  readonly currentRoute = computed(() =>
    parseWorkspaceShellRoute(this.currentUrl()),
  );
  readonly currentContext = computed(() => this.currentRoute().context);
  readonly currentSection = computed(() => this.currentRoute().section);
  readonly showDashboard = computed(() =>
    this.startupPreferences.showDashboard(),
  );
  readonly brandLink = computed(() =>
    this.startupPreferences.getFirstAvailableWorkspacePath(
      this.showDashboard(),
    ),
  );
  readonly brandTooltipKey = computed(() =>
    this.showDashboard()
      ? "WORKSPACE.SHELL.RAIL_DASHBOARD"
      : "WORKSPACE.SHELL.RAIL_SOURCES",
  );
  readonly brandAriaLabelKey = computed(() =>
    this.showDashboard()
      ? "WORKSPACE.SHELL.OPEN_DASHBOARD"
      : "WORKSPACE.SHELL.OPEN_SOURCES",
  );
  readonly workspaceLinks = computed<PortalRailLink[]>(() => {
    this.languageTick();

    // Order in the side menu: Home first, then the playlist's own sections
    // (added by the rail), then everyday lists, then occasional tools.
    const links: PortalRailLink[] = [];

    if (this.showDashboard()) {
      links.push({
        icon: "space_dashboard",
        tooltip: this.translateText("WORKSPACE.SHELL.RAIL_DASHBOARD"),
        label: "Home",
        group: "home",
        path: ["/workspace/dashboard"],
        exact: true,
      });
    }

    if (this.runtime.supportsGlobalSearch) {
      links.push({
        icon: "manage_search",
        tooltip: this.translateText("WORKSPACE.SHELL.SEARCH_GLOBAL_PLACEHOLDER").replace(/\.+$/, ""),
        label: "Search",
        group: "main",
        path: ["/workspace/search"],
        exact: true,
      });
    }

    links.push({
      icon: "favorite",
      tooltip: this.translateText("HOME.PLAYLISTS.GLOBAL_FAVORITES"),
      label: "Favorites",
      group: "main",
      path: ["/workspace/global-favorites"],
      exact: true,
    });

    links.push({
      icon: "history",
      tooltip: this.translateText("WORKSPACE.SHELL.RAIL_GLOBAL_RECENT"),
      label: "History",
      group: "main",
      path: ["/workspace/global-recent"],
      exact: true,
    });

    links.push({
      icon: "playlist_play",
      tooltip: this.translateText("WORKSPACE.SHELL.RAIL_SOURCES"),
      label: "Sources",
      group: "tools",
      path: ["/workspace/sources"],
    });

    if (
      this.runtime.supportsGlobalSearch &&
      this.playlists().some((playlist) => Boolean(playlist.serverUrl))
    ) {
      links.push({
        icon: "theater_comedy",
        tooltip: this.translateText("XTREAM.ACTOR_FILMOGRAPHY"),
        label: "Actors",
        group: "tools",
        path: ["/workspace/filmography"],
        exact: true,
      });
    }

    links.push({
      icon: "arm_link_play",
      tooltip: this.translateText("WORKSPACE.SHELL.RAIL_DIRECT_PLAY"),
      label: "Play link",
      group: "tools",
      path: ["/workspace/tools/direct-play"],
      exact: true,
    });

    links.push({
      icon: "language",
      tooltip: this.translateText("WORKSPACE.SHELL.RAIL_BROWSER"),
      label: "Browser",
      group: "tools",
      path: ["/workspace/browser"],
      exact: true,
    });

    links.push({
      icon: "smart_display",
      tooltip: this.translateText("WORKSPACE.SHELL.RAIL_YOUTUBE"),
      label: "YouTube",
      group: "tools",
      path: ["/workspace/youtube"],
      exact: true,
    });

    return links;
  });
  readonly isDashboardRoute = computed(
    () => this.currentRoute().kind === "dashboard",
  );
  readonly isSourcesRoute = computed(
    () => this.currentRoute().kind === "sources",
  );
  readonly isSettingsRoute = computed(
    () => this.currentRoute().kind === "settings",
  );
  readonly railContext = computed<WorkspacePortalContext | null>(() => {
    const routeContext = this.currentContext();
    if (routeContext) {
      return routeContext;
    }

    const currentRoute = this.currentRoute();
    if (
      currentRoute.kind !== "dashboard" &&
      currentRoute.kind !== "sources" &&
      currentRoute.kind !== "settings" &&
      currentRoute.kind !== "tool" &&
      currentRoute.kind !== "browser" &&
      currentRoute.kind !== "youtube" &&
      currentRoute.kind !== "global-favorites" &&
      currentRoute.kind !== "global-recent" &&
      currentRoute.kind !== "global-search" &&
      currentRoute.kind !== "filmography"
    ) {
      return null;
    }

    const activePlaylist = this.activePlaylist();
    if (!activePlaylist?._id) {
      return null;
    }

    return {
      provider: getProviderFromPlaylist(activePlaylist),
      playlistId: activePlaylist._id,
    };
  });
  readonly dashboardXtreamContext = computed<WorkspacePortalContext | null>(
    () => {
      if (!this.isDashboardRoute()) {
        return null;
      }

      const context = this.railContext();
      if (!context || context.provider !== "xtreams") {
        return null;
      }

      return context;
    },
  );
  readonly contextPanel = computed(() => this.currentRoute().contextPanel);
  readonly showContextPanel = computed(
    () => this.currentRoute().contextPanel !== "none",
  );
  readonly railProviderClass = computed(() => {
    const context = this.railContext();
    if (!context) {
      return "rail-context-region";
    }

    return `rail-context-region rail-context-region--${context.provider}`;
  });
  readonly primaryContextLinks = computed<PortalRailLink[]>(() => {
    this.languageTick();

    const context = this.railContext();
    if (!context) {
      return [];
    }

    return translateRailLinks(
      buildPortalRailLinks({
        provider: context.provider,
        playlistId: context.playlistId,
        workspace: true,
      }).primary,
      context.provider,
      (key, params) => this.translateText(key, params),
    );
  });
  readonly secondaryContextLinks = computed<PortalRailLink[]>(() => {
    this.languageTick();

    const context = this.railContext();
    if (!context) {
      return [];
    }

    return translateRailLinks(
      buildPortalRailLinks({
        provider: context.provider,
        playlistId: context.playlistId,
        workspace: true,
      }).secondary,
      context.provider,
      (key, params) => this.translateText(key, params),
    );
  });
  constructor() {
    this.router.events
      .pipe(
        filter(
          (event): event is NavigationEnd => event instanceof NavigationEnd,
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => {
        this.currentUrl.set(event.urlAfterRedirects);
        this.startupPreferences.persistLastRestorablePath(
          event.urlAfterRedirects,
        );
      });
  }

  private translateText(
    key: string,
    params?: Record<string, string | number>,
  ): string {
    return this.translate.instant(key, params);
  }
}
