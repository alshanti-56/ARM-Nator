import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { PORTAL_PLAYER } from '@arm-nator/providers/shared/util';
import {
    StalkerFavoritesService,
    StalkerStore,
} from '@arm-nator/providers/stalker/data-access';
import {
    StalkerLiveFacadeService,
    provideStalkerLiveFacade,
} from './stalker-live-facade.service';

function setup() {
    const currentPlaylist = signal<{ _id: string } | undefined>(undefined);
    const selectedContentType = signal('vod');
    const store = {
        currentPlaylist,
        selectedContentType,
        selectedCategoryId: signal<string | null>(null),
        selectedItem: signal(null),
        getCategoryResource: signal([]),
        getPaginatedContent: signal([]),
        isPaginatedContentLoading: signal(false),
        loadError: signal(null),
        setSelectedContentType: jest.fn((type: string) =>
            selectedContentType.set(type)
        ),
        setSelectedCategory: jest.fn(),
        preloadItvChannels: jest.fn(),
        setSelectedItem: jest.fn(),
    };
    TestBed.configureTestingModule({
        providers: [
            ...provideTranslateService(),
            ...provideStalkerLiveFacade(),
            { provide: StalkerStore, useValue: store },
            { provide: PORTAL_PLAYER, useValue: {} },
            {
                provide: StalkerFavoritesService,
                useValue: { isFavorite: () => false, toggle: jest.fn() },
            },
        ],
    });
    const facade = TestBed.inject(StalkerLiveFacadeService);
    const play = jest
        .spyOn(
            facade as unknown as { playChannel: () => Promise<void> },
            'playChannel'
        )
        .mockResolvedValue(undefined);
    return { facade, store, currentPlaylist, play };
}

describe('StalkerLiveFacadeService', () => {
    afterEach(() => TestBed.resetTestingModule());

    it('shows live channels and filters them by category', () => {
        const { facade, store } = setup();
        facade.initialize('20', 'source', null);
        expect(store.setSelectedContentType).toHaveBeenCalledWith('itv');
        expect(store.setSelectedCategory).toHaveBeenCalledWith('20');
        expect(store.preloadItvChannels).toHaveBeenCalled();
    });

    it.each(['source', 'other'])(
        'opens a channel from Home only when it belongs to the open source (%s)',
        (selectedSource) => {
            const row = { id: 'opaque-live', name: 'Fixture channel' };
            const { facade, currentPlaylist, play } = setup();
            facade.initialize('20', 'source', {
                openStalkerDiscoveryItem: {
                    playlistId: selectedSource,
                    providerItemId: 'opaque-live',
                    row,
                },
            });
            TestBed.tick();
            expect(play).not.toHaveBeenCalled();

            currentPlaylist.set({ _id: 'source' });
            TestBed.tick();
            expect(play).toHaveBeenCalledTimes(selectedSource === 'source' ? 1 : 0);
            if (selectedSource === 'source') {
                expect(play.mock.calls[0][0]).toEqual(
                    expect.objectContaining({ key: 'opaque-live', source: row })
                );
            }
            TestBed.tick();
            expect(play).toHaveBeenCalledTimes(selectedSource === 'source' ? 1 : 0);
        }
    );
});
