import {
    catalogueIdentityKey,
    optionalStalkerViewingItem,
    type CatalogueItemIdentity,
    type ViewingResume,
} from '@arm-nator/shared/interfaces';
import type { StalkerCatalogRow } from './stalker.store';
import { episodeNumber, seasonNumber } from './stalker-store-rows';

/**
 * The identity the player saves Stalker progress under. It must match the
 * one `StalkerStore.resolveItvPlayback` attaches to the playback.
 */
export function stalkerPlaybackIdentity(
    playlistId: string,
    row: StalkerCatalogRow,
): CatalogueItemIdentity | null {
    const episode = episodeNumber(row);
    return (
        optionalStalkerViewingItem(playlistId, row, {
            episodeNumber: episode,
            seasonNumber: episode === undefined ? undefined : seasonNumber(row),
        })?.identity ?? null
    );
}

/** Saved progress for one portal, keyed by the playback identity. */
export type StalkerViewingStates = ReadonlyMap<string, ViewingResume>;

export async function loadStalkerViewingStates(
    playlistId: string,
): Promise<StalkerViewingStates> {
    const states = new Map<string, ViewingResume>();
    const history = window.electron?.dbGetViewingHistory;
    if (!history) return states;
    try {
        for (const entry of await history(playlistId)) {
            const resume = entry.resume ?? entry.raw;
            if (entry.item?.identity && resume) {
                states.set(catalogueIdentityKey(entry.item.identity), resume);
            }
        }
    } catch {
        // Progress marks are optional; browsing keeps working without them.
    }
    return states;
}

export function stalkerViewingStateFor(
    states: StalkerViewingStates,
    playlistId: string,
    row: StalkerCatalogRow,
): ViewingResume | null {
    const identity = stalkerPlaybackIdentity(playlistId, row);
    return identity ? (states.get(catalogueIdentityKey(identity)) ?? null) : null;
}

/** Where the viewer stopped, or null when nothing is saved. */
export async function readStalkerViewingResume(
    playlistId: string,
    row: StalkerCatalogRow,
): Promise<ViewingResume | null> {
    const lookup = window.electron?.dbGetViewingResume;
    const identity = stalkerPlaybackIdentity(playlistId, row);
    if (!lookup || !identity) return null;
    try {
        return (await lookup(identity)) ?? null;
    } catch {
        return null;
    }
}

export function stalkerResumeProgressPercent(
    resume: ViewingResume | null | undefined,
): number {
    if (!resume || resume.finished || !resume.durationSeconds) return 0;
    const percent = (resume.positionSeconds / resume.durationSeconds) * 100;
    return Math.max(1, Math.min(99, Math.round(percent)));
}

export function isStalkerResumeInProgress(
    resume: ViewingResume | null | undefined,
): boolean {
    return !!resume && !resume.finished && resume.positionSeconds > 10;
}
