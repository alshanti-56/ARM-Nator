import {
    buildStalkerFavorite,
    matchesStalkerFavorite,
    stalkerFavoriteKindOf,
    stalkerFavoriteRow,
    stalkerFavoriteStoredId,
} from './stalker-favorites';
import { stalkerPlaybackIdentity } from './stalker-viewing-progress';
import type { StalkerCatalogRow } from './stalker.store';

const movie = {
    id: '42',
    name: 'Fixture Movie',
    cmd: 'movie-command',
    category_id: '7',
    screenshot_uri: '/posters/42.jpg',
    info: { name: 'Fixture Movie', tmdb_cast: [{ name: 'Someone' }] },
} as unknown as StalkerCatalogRow;

describe('Stalker favorites', () => {
    it('stores the section with the id so channels and movies never collide', () => {
        const favorite = buildStalkerFavorite('vod', movie);

        expect(favorite.id).toBe('vod:42');
        expect(stalkerFavoriteStoredId(favorite)).toBe('vod:42');
        expect(matchesStalkerFavorite(favorite, 'vod', movie)).toBe(true);
        expect(matchesStalkerFavorite(favorite, 'itv', movie)).toBe(false);
    });

    it('keeps the portal details but drops TMDB extras', () => {
        const favorite = buildStalkerFavorite('vod', movie);

        expect(favorite.title).toBe('Fixture Movie');
        expect(favorite.cover).toBe('/posters/42.jpg');
        expect(favorite['info']).toEqual({ name: 'Fixture Movie' });
    });

    it('gives back the original portal row for playback', () => {
        const row = stalkerFavoriteRow(buildStalkerFavorite('vod', movie));

        expect(row.id).toBe('42');
        expect(row.cmd).toBe('movie-command');
        expect(row['stalker_kind']).toBeUndefined();
        expect(row['source_id']).toBeUndefined();
    });

    it('recognises favorites saved by older versions', () => {
        const legacySeries = { id: '9', category_id: 'series', title: 'Old' };
        const legacyChannel = { id: '3', category_id: 'itv' };

        expect(stalkerFavoriteKindOf(legacySeries)).toBe('series');
        expect(stalkerFavoriteKindOf(legacyChannel)).toBe('itv');
        expect(
            matchesStalkerFavorite(legacySeries, 'series', { id: '9' } as StalkerCatalogRow)
        ).toBe(true);
        expect(
            matchesStalkerFavorite(legacySeries, 'vod', { id: '9' } as StalkerCatalogRow)
        ).toBe(false);
    });
});

describe('Stalker playback identity', () => {
    it('matches the identity a movie is saved under', () => {
        expect(stalkerPlaybackIdentity('portal', movie)).toEqual({
            sourceType: 'stalker',
            playlistId: 'portal',
            contentKind: 'vod',
            providerItemId: '42',
        });
    });

    it('includes season and episode numbers for episodes', () => {
        const episode = {
            id: '42:3',
            series_number: 5,
            season_number: 2,
        } as unknown as StalkerCatalogRow;

        expect(stalkerPlaybackIdentity('portal', episode)).toEqual({
            sourceType: 'stalker',
            playlistId: 'portal',
            contentKind: 'episode',
            providerItemId: JSON.stringify(['42:3', 2, 5]),
        });
    });
});
