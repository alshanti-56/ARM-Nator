import { InjectionToken, Signal } from '@angular/core';
import { PortalCatalogProvider } from './portal-catalog-facade';

/** One live channel, as the shared Live TV screen shows it. */
export interface PortalLiveChannel {
    /** Stable identity within the source (used for selection and favorites). */
    readonly key: string;
    readonly name: string;
    readonly logo?: string;
    /** The source's own row, handed back on play and favorite actions. */
    readonly source: unknown;
}

export interface PortalLivePlayOptions {
    /** False when the setting "open streams on double-click" wants a preview. */
    readonly startPlayback: boolean;
    /** Channels in the order on screen, for the player's previous/next. */
    readonly queue: readonly PortalLiveChannel[];
}

/**
 * What a source supplies so the shared Live TV screen can show its channels.
 * Each source (Xtream, Stalker) provides one per route; the screen itself is
 * the same for all of them.
 */
export interface PortalLiveFacade {
    readonly provider: PortalCatalogProvider;
    /** Name of the open category, or "All channels". */
    readonly categoryTitle: Signal<string>;
    /** Every channel in the open category, in the source's own order. */
    readonly channels: Signal<readonly PortalLiveChannel[]>;
    readonly isLoading: Signal<boolean>;
    readonly selectedChannelKey: Signal<string | null>;
    /** A message when the channel list could not be loaded. */
    readonly loadError?: Signal<string | null>;
    /** A message when the last channel could not be played. */
    readonly playbackError?: Signal<string | null>;
    /** Separate remembered sort/view choices per source. */
    readonly storageKeyPrefix: string;

    /**
     * Called when the screen opens and after each navigation to it.
     * `sourceId` is the source named in the address (its `:id`), and
     * `navigationState` the state the navigation carried, if any.
     */
    initialize(
        categoryId: string | null,
        sourceId: string | null,
        navigationState: Record<string, unknown> | null
    ): void;
    play(channel: PortalLiveChannel, options: PortalLivePlayOptions): void;
    isFavorite(channel: PortalLiveChannel): boolean;
    toggleFavorite(channel: PortalLiveChannel): void;
}

export const PORTAL_LIVE_FACADE = new InjectionToken<PortalLiveFacade>(
    'PORTAL_LIVE_FACADE'
);
