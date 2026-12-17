import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { provideTranslateService } from '@ngx-translate/core';
import { BehaviorSubject, Subject } from 'rxjs';
import { CategoryContentViewComponent } from '@arm-nator/providers/catalog/feature';
import { CatalogueNavigationStateService, PORTAL_CATALOG_FACADE } from '@arm-nator/providers/shared/util';
import { UiPerformanceService } from '@arm-nator/services';

const query = (value: Record<string, string>) => new BehaviorSubject(convertToParamMap(value));

describe('catalogue navigation render restoration', () => {
    afterEach(() => TestBed.resetTestingModule());

    it('restores Xtream filters and page before restoring scroll after loading ends', async () => {
        const events = new Subject<unknown>();
        const router = { url: '/workspace/xtreams/source/vod?q=Matrix&page=3', events, navigate: jest.fn() };
        const route = { paramMap: query({}), queryParamMap: query({ q: 'Matrix', page: '3' }) };
        const loading = signal(true);
        const page = signal(0), limit = signal(25), sort = signal('date-desc'), rating = signal<number | null>(null), genre = signal<string | null>(null), year = signal<number | null>(null);
        const resetPage = () => page.set(0);
        const catalog = {
            provider: 'xtream', supportsRatingSort: true, pageSizeOptions: [10, 25, 50, 100],
            contentType: signal('vod'), limit, pageIndex: page, selectedCategory: signal({ name: 'Movies' }),
            paginatedContent: signal([]), selectedItem: signal(null), totalPages: signal(4), isPaginatedContentLoading: loading,
            selectedCategoryTitle: signal('Movies'), categoryItemCount: signal(100), contentSortMode: sort,
            minRating: rating, genreFilter: genre, yearFilter: year, availableGenres: signal(['Drama']), availableYears: signal([2024]),
            initialize: jest.fn(), setSearchQuery: resetPage, setPage: (value: number) => page.set(value),
            setLimit: (value: number) => { limit.set(value); resetPage(); },
            setContentSortMode: (value: string) => { sort.set(value); resetPage(); },
            setMinRating: (value: number | null) => { rating.set(value); resetPage(); },
            setGenreFilter: (value: string | null) => { genre.set(value); resetPage(); },
            setYearFilter: (value: number | null) => { year.set(value); resetPage(); },
            getItemProgress: () => ({}), selectItem: () => ['20', '2001'],
        };
        await TestBed.configureTestingModule({ imports: [CategoryContentViewComponent], providers: [
            ...provideTranslateService(), { provide: Router, useValue: router }, { provide: ActivatedRoute, useValue: route },
            { provide: PORTAL_CATALOG_FACADE, useValue: catalog }, { provide: UiPerformanceService, useValue: { painted: jest.fn() } },
        ] }).overrideComponent(CategoryContentViewComponent, { set: { template: '<app-grid-list />', imports: [], schemas: [CUSTOM_ELEMENTS_SCHEMA] } }).compileComponents();
        TestBed.inject(CatalogueNavigationStateService).save(router.url, { scrollTop: 420, limit: 50, sortMode: 'name-asc', minRating: 7, genreFilter: 'Drama', yearFilter: 2024 });
        const fixture = TestBed.createComponent(CategoryContentViewComponent);
        fixture.detectChanges();
        expect([page(), limit(), sort(), rating(), genre(), year()]).toEqual([2, 50, 'name-asc', 7, 'Drama', 2024]);
        const grid = fixture.nativeElement.querySelector('app-grid-list');
        expect(grid.scrollTop).toBe(0);
        loading.set(false); fixture.detectChanges();
        expect(grid.scrollTop).toBe(420);
        fixture.componentInstance.onItemClick({ xtream_id: 2001, category_id: 20 });
        expect(router.navigate).toHaveBeenCalledWith(['20', '2001'], expect.objectContaining({ state: { catalogueOrigin: router.url }, queryParamsHandling: 'preserve' }));
    });

});
