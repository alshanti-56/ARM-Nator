# Current handoff

Last updated: 9 December 2026. This file replaces earlier session handoffs.
Use the project README for supported features and this file for delivery state.

## Side menu and list layout (16 December 2026)

- The side menu shows a short word under every icon and is grouped: Home;
  the playlist's Movies, Live TV, Series and New; then Search, Favorites,
  History; then the occasional tools (Sources, Actors, Play link, Browser,
  YouTube). The Xtream "Search (this playlist)" rail icon was removed because
  the top search bar opens the same page.
- Lists scroll instead of paging. Live TV's list view hands every channel to
  the virtual-scrolling list. Movies and Series start with 100 items and add
  100 more as you near the bottom (`showMoreItems` on the catalog facade); the
  Live TV grid adds 120 logos at a time. The page-size choice is no longer
  stored, and the poster grid no longer has page buttons.
- Xcode's SDK moved to 27.3, so the KSPlayer Metal build needed the Metal
  Toolchain again (`xcodebuild -downloadComponent MetalToolchain`).
- Installed in /Applications on 16 December and checked there: the labelled
  menu, Live TV reaching its last channels (End key) in one list, and Movies
  adding new titles on each jump to the bottom.

## Dependency and toolchain upgrade (December 2026)

- Node 26.14.0 and pnpm 12.26.0; every direct dependency on its latest stable
  release, including Nx 24, Electron 45 and Angular 22.3. TypeScript stays on
  6.0 because Angular 22 does not support TypeScript 7.
- Nx 24 replaced the `@nx/eslint:lint` and `@nx/jest:jest` executors with
  inferred tasks registered in `nx.json`. Inferred Jest tasks run in each
  project directory, so specs must not resolve paths from `process.cwd()`.
- `@angular/animations` and `@angular/platform-browser-dynamic` were removed;
  no component used animation triggers.
- `electron-backend:test` runs `tools/testing/run-node-tests.mjs`, the same
  Node-test selection as `pnpm test`.
- `tools/dev-electron.mjs` now waits for the previous Electron process to exit
  (SIGKILL after 10 seconds) before starting the next one. Starting early lost
  the single-instance lock and the new window quit.
- Verified on 9 December: `pnpm test` (772 passed), `pnpm test:angular`, every
  Nx `test` target, `pnpm lint` (0 errors, file-length warnings only),
  `pnpm build`, `pnpm test:native-switch` with a generated H.264/mono AAC
  fixture (3 MPV/KSPlayer switches), `pnpm package`, and a `pnpm dev` launch
  against the real catalogue. `pnpm audit` still reports `tar@7` under
  `node-gyp` and `glob@7` under `@electron/asar`/`rimraf`; both need upstream
  releases. See [toolchain](toolchain.md).
- Native builds need Xcode's Metal Toolchain component
  (`xcodebuild -downloadComponent MetalToolchain`) plus Homebrew `meson` and
  `pkgconf` for the Embedded MPV runtime.

## Installed application

- Packaged build: `dist/executables/arm-nator-0.34.0-mac-arm64.dmg`
  (SHA-256 `8f9c6a2fff02fb9af989a23dbb5c68ddb55b715343097fafc63ef7cd2a3f9e06`),
  ad-hoc signed, built 9 December 2026. It has not been installed in place of
  an existing copy.

## Supported source boundary

Add Source exposes Xtream and Stalker. M3U channel-playlist import is not
supported. On 9 December 2026 its leftover code was removed: the M3U channel
list in the playlist state, M3U refresh/auto-update/raw-export service methods,
the unused radio audio player and the auto-refresh badge. Database columns and
backup fields from that era (`autoRefresh`, `filename`, `url`, `filePath`, the
playlist payload) are kept so existing databases and backups still load.
Individual `.m3u8` playback through Direct Play is unaffected.

## Latest verified changes

Stalker counts every loaded item by opaque category ID. The sidebar and Manage
Categories share those counts. Complete live lists use local exact counts;
paged Movies/Series retain known provider totals or display loaded lower
bounds with `+`. Unknown totals remain unknown. Visibility preferences remain
separate for each source and Live TV/Movies/Series section.

The 18 October count delivery passed 8 Node tests, 5 Angular tests, UI TypeScript,
and focused lint with 0 errors and one existing file-length warning. Production
packaging, deep/strict ad-hoc signature verification, ZIP integrity/hash and
DMG checksum passed. Actual Stalker live data showed 23,833 loaded channels:
Pay Per View 35, UFC 6, Boxing 17 in both sidebar and manager. These are dated
observations, not fixed provider catalogue sizes or a fresh full-suite run.
Evidence remains in `.superpowers/sdd/stalker-category-counts-20261018/`.

## Earlier delivered behavior to preserve

- Xtream and Stalker category management; scoped dialog sizing, search, scrolling,
  save/cancel, persistent visibility, and corrected Stalker account layout.
- Native video beneath the Angular foreground; controls/settings/tooltips above
  video, plus a floating mini-player over Browser/YouTube pages.
- Watched-frame thumbnails for HTML5/ArtPlayer: bounded RAM cache, 120 frames or
  2 MiB, at most one sample per 30-second watched interval. No extra media fetch
  or seek for capture; restart clears captured frames. Native engines still
  rely on supplied previews. No promise of unwatched full-timeline previews.
- Shared viewing progress/preferences, conservative work matching, versions,
  automatic version ranking, and explicit portal search. Historical four-stage
  acceptance reports are in the archive; later fixes were not a full re-audit.
- Original playback diagnostic URLs/headers/cookies remain locally replayable.
  Do not silently redact the original records or infer media authorization
  merely from a successful provider login.

## Known limitations and remaining work

- Chromium Escape can exit HTML fullscreen before closing Settings/dock menus.
- Earlier newly signed test clones sometimes stalled before readiness in a
  filesystem open. Their exact first-launch cause was not established;
  universal cold-start performance is not verified.
- HDR, multiple display scales, VoiceOver, screen sharing, forced MPV software
  decoding, and systematic dropped-frame measurements lack broad acceptance.
- Broad provider compatibility is incremental. A 401/recovery alone does not
  establish why a server rejected a request; retain request-level evidence.

## Working conventions

Preserve uncommitted work. The user requested primary-agent implementation
without Luna/delegation and revoked the old usage-limit pause rule.
Use CUA for GUI actions. Avoid DevTools during native transparency QA because
it makes Electron windows opaque. Verify a packaged result before calling it
installed, and distinguish focused checks from full-suite acceptance.

Update this handoff in place. Keep one [documentation guide](README.md).
Historical originals and reports are recoverable from the sibling archive
described in the guide; screenshot/log evidence and build backups remain in
their original locations.


## Click feedback and poster cards (17 December 2026)

- Side-menu buttons shrink slightly while pressed, and a thin bar slides along the top of the content area while a
  screen opens (it appears only if the switch takes longer than about 0.1 s).
- Poster grids: images fade in instead of popping in; rating and year sit together in one pill on the poster
  ("★ 8.0 · 2004"); a rating of 0 is hidden; the line under the title shows only the genre.
- Installed in /Applications and checked on Movies and Series. The loading bar itself was not caught on screen:
  the switches tried were faster than its 0.1 s delay.

## Side menu scrolling and top bar heights (17 December 2026)

- The side menu used to be a window-drag area (`app-region: drag`), and Electron ignores the mouse wheel over drag
  areas, so scrolling only worked when the pointer was on a button. Now only a strip at the top (beside the window
  buttons) drags the window; Home stays fixed at the top, Account/Settings at the bottom, and the list in between
  scrolls from anywhere.
- Top bar: playlist picker, search box, icon buttons and logo are all 36 px tall.
- Checked in the installed app at a window tall enough to show the whole menu; the scrolling itself was not tried in
  a short window.

## One set of screens for every source (17 December 2026)

- Stalker no longer has its own list screens. Movies, Series and Recently added use the shared
  `CategoryContentViewComponent`; Live TV for Xtream and Stalker uses the new shared `PortalLiveViewComponent`.
  Each source only supplies data and playback through a facade given in its routes (`provideStalkerCatalogFacade`,
  `provideStalkerLiveFacade`, `provideXtreamCatalogFacade`, `provideXtreamLiveFacade`).
- Stalker lists come from the portal page by page, newest first (`sortby: 'added'`); the shared screen asks for the
  next page as you scroll. Stalker offers newest-first and name sorts only; the section search asks the portal.
  Stalker's `search` route now opens the movie list with the search applied.
- Detail pages already shared `PortalDetailShellComponent`; their data and playback stay per source.
- Removed: the old Stalker list layout, its unused "all channels" and actor screens, the Xtream-only Live TV screen and
  channel list, the Stalker list memory, the poster grid's page buttons, and four inner window-drag areas that
  blocked scrolling and clicks (only the top bar and the strip above the side menu drag the window now).
- Checked in the installed app with Xtream (Movies, a movie page, Live TV list/grid and categories). No Stalker
  source is set up, so Stalker screens were checked by tests and the build only.


## One text scale and one set of text colors (17 December 2026)

- Every text size now comes from eight steps defined in `apps/desktop-ui/src/m3-theme.scss`:
  `--app-font-size-2xs` (10px) up to `--app-font-size-2xl` (24px). Icons and big display text keep their own sizes.
  Before this there were over 60 different sizes. New styles should use these steps, never raw px/rem.
- Font weights are limited to 400, 500, 600 and 700.
- Text colors use the app's own colors: `--app-heading-color`, `--app-body-color`, `--app-muted-color`
  (the player keeps its own white-on-video colors).
- Dark mode is the main theme; light is optional. Dark text colors were brightened so each step reads at
  4.5:1 or better even on the lightest dark card: body `#aab1c3`, faded `#8a93a8`. Check dark first.
- The Refine menu had light-only colors (dark text on the dark menu). It now uses the shared theme colors.
  The welcome screens' light colors now follow the app's theme, not the Mac's own light/dark setting.
  All pop-up menu options use the 14px list size.
- Category list names now match other lists (14px). The sort chip and Refine button share one 34px height.
- Settings rows put the control under the text when the window is narrow, instead of crushing the text.

## One search rule (18 December 2026)

- The top search box searches the list on screen; on Home it searches all sources (opens `/workspace/search?q=`).
- The side menu has a single Search (all sources). The extra Stalker "Search" item, which only redirected to
  Movies, was removed. The command palette's "search this playlist" still opens Xtream advanced search, and
  for Stalker it opens the Movies list, where the portal search lives.

## Background source checks can be turned off and give up on dead sources (18 December 2026)

- Settings > Playback > "Check sources in the background" (`backgroundSourceChecks`, missing = on). When off,
  the scheduler starts no background checks; manual "check now" and learning from real viewing still work.
- A category that fails 3 background checks in a row (`SOURCE_PLAYBACK_POLICY.maxBackgroundFailures`) is not
  retried in the background. Watching from that source resets the count, so it comes back on its own.
- Settings tick boxes stay on the same line as their text (`.setting-item__toggle` is `flex: 0 0 auto`).

## Auto uses what source checks learn (18 December 2026)

- Before this, background check results only showed as badges on the Sources screen; Auto ignored them.
- `rankDiscoveryVersions` now takes `sourceHealth` (`working` / `untested` / `unstable` / `failed`, keyed by
  `playlistId:contentType`). Order: failing sources last, then a title that played before, then working >
  untested > unstable, then language, resolution and source order. Results older than 7 days count as untested;
  "mixed" stays neutral. Built in `AppPortalDiscoveryService.ranking()` from `SourcePlaybackStoreService`.
- Background checks also pause while a laptop is on battery (`navigator.getBattery()`).
- Checked on screen: "Warrior" moved from 5gtv.online (movies check failed) to vipxtv.net (movies verified).

## One place for saved preferences (18 December 2026)

- Everything that used browser memory (`localStorage`), the `@ngx-pwa/local-storage` settings library, the old
  `ngx-indexed-db` playlist store and the Electron `electron-conf` file now lives in the SQLite `app_state` table.
  Renderer keys are `pref:<old key>`, main-process keys are `main:<KEY>`.
- Renderer: `appPreferences` in `libs/shared/interfaces/src/lib/app-preferences.ts` (same getItem/setItem/removeItem
  shape, plus getJson/setJson/entries). `loadAppPreferences()` runs in `apps/desktop-ui/src/main.ts` before
  bootstrap and moves old browser data once (flag `preferences-moved-to-database-v1`), then clears it.
  Without the Electron bridge (tests) it falls back to browser storage.
- Main: `store` in `apps/electron-backend/src/app/services/store.service.ts` keeps the old get/set shape;
  `loadMainPreferences()` runs before the window opens; the old `config.json` is renamed `config.json.moved-to-database`.
  Window size is saved on resize/move, so quitting never loses it.
- Backups now include `preferences`; importing one restores them and reloads the app.
- Never use `localStorage` directly in new code; use `appPreferences`.
- Checked on the real install: settings, window size, last source, sort modes and player memory all came across.

## One timeout rule for server requests (18 December 2026)

- `PROVIDER_REQUEST_TIMEOUTS` in `libs/shared/interfaces/src/lib/provider-request-timeouts.ts`: quick 15 s (sign-in,
  account info, categories, Stalker calls), large 30 s (whole Xtream lists, Stalker `create_link`), stream probe 12 s,
  TMDB 15 s. `xtreamRequestTimeoutMs(action)` / `stalkerRequestTimeoutMs(action)` pick one.
- Used by the Xtream and Stalker handlers (desktop and web mode), the stream inspector, the Xtream stream check, and
  TMDB (which before had no timeout at all). Xtream sign-in now gives up after 15 s instead of 30 s.
- Grill item 12 (two state styles, three request tools): owner chose to keep them; only this timeout fix was done.

## One ruler for sizes (18 December 2026)

- Tokens in `apps/desktop-ui/src/m3-theme.scss` `:root`: `--app-control-height` 36px (compact 28px),
  `--app-radius-sm/md/lg/pill` 6/10/14/999px, `--app-space-1..6` 4/8/12/16/24px. All Material buttons and
  button toggles use the control height.
- Every `.scss` border-radius was mapped to the three sizes (4–7→sm, 8–11→md, 12–20→lg, ≥100→pill) and every gap,
  padding and margin under 24px snapped to 4/8/12/16 (ties go smaller). Side menu (`workspace-shell-rail*`,
  `nav-list.scss`) and the top bar header were left untouched: snapping made the rail overflow.
- Tailwind removed (it was used in 5 places): `.full-width` utility in `styles.scss`, rail list styles in
  `portal-rail-links.component.scss`.
- New styles: use the tokens, not raw px values.

## Font: SF Pro (18 December 2026)

- All app text uses Apple's system font (`$app-font-stack` in `m3-theme.scss`, body in `styles.scss`):
  `-apple-system, BlinkMacSystemFont, system-ui`. DM Sans, Roboto and Crimson Pro are removed (files and packages).
  JetBrains Mono stays for technical text. Subtitles were never affected (players use the system or their own fonts).

## Icons: Phosphor (18 December 2026)

- `apps/desktop-ui/src/app/phosphor-icons.ts` maps Material icon names to Phosphor and swaps them centrally with a
  MutationObserver (started in `main.ts`), so templates still write `<mat-icon>play_arrow</mat-icon>`, including
  names bound at runtime. The Angular text node is moved into a hidden `.ph-source` span (Angular removes nodes with
  `node.remove()`, so this is safe). Unknown names keep the Material glyph (Material font stays as fallback).
- `name:fill` in the map picks Phosphor's filled style. Side menu: selected item filled, others outline
  (rules at the end of `styles.scss`). Movies uses `film-slate` instead of the custom slate-reel glyph; Home is `house`.
- New icon? Add its Material name to the map, or it falls back to Material.
- Owner preference: distinctive design, not Apple as the standard.

## Decision: app ID (18 December 2026)

- Keep `com.fourgray.arm-nator` for now. Change it to the owner's own ID together with signing/notarising (item 27),
  so the one-time Dock/permissions redo happens once. Data in `~/.arm-nator` does not depend on the ID.

## Owner decisions on the "bad choices" review (finished 18 December 2026)

Done: search (7), background checks (8, plus smarter Auto ranking), one storage (11), timeouts (12), size standard
and Tailwind removal (13), unused packages (15), real bold then SF Pro (16-17), Phosphor icons (19), unused phone/web
icons (22). Keep as is / skipped, don't re-propose without a reason: 1-5, player engines (6, skipped for now),
Electron vs Den (9-10: keep Electron), big files (14), translations (18), old-name leftovers and YouTube referer (21),
version bumps (23), CI (24), tool updates (25), KSPlayer build cache (26), signing (27). App ID (20) changes only
together with signing.
