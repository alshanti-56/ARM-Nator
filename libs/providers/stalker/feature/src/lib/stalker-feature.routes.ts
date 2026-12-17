import { Route } from '@angular/router';
import { provideStalkerWorkspaceRouteSession } from './stalker-workspace-route-session.service';
import { provideStalkerCatalogFacade } from './stalker-catalog-facade.service';
import { provideStalkerLiveFacade } from './stalker-live-facade.service';

type ComponentLoader = NonNullable<Route['loadComponent']>;

const loadCategoryContentViewComponent: ComponentLoader = () =>
    import('@arm-nator/providers/catalog/feature').then(
        (c) => c.CategoryContentViewComponent
    );

const loadPortalLiveViewComponent: ComponentLoader = () =>
    import('@arm-nator/providers/catalog/feature').then(
        (c) => c.PortalLiveViewComponent
    );

const loadStalkerContentDetailComponent: ComponentLoader = () =>
    import('./stalker-content-detail/stalker-content-detail.component').then(
        (c) => c.StalkerContentDetailComponent
    );

export function createStalkerRoutes(): Route[] {
    return [
        {
            path: ':id',
            providers: provideStalkerWorkspaceRouteSession(),
            children: [
                {
                    path: '',
                    redirectTo: 'itv',
                    pathMatch: 'full',
                },
                {
                    path: 'itv',
                    data: { contentType: 'itv' },
                    providers: provideStalkerLiveFacade(),
                    children: [
                        { path: '', loadComponent: loadPortalLiveViewComponent },
                        { path: ':categoryId', loadComponent: loadPortalLiveViewComponent },
                    ],
                },
                {
                    path: 'vod',
                    data: { contentType: 'vod' },
                    providers: provideStalkerCatalogFacade('vod'),
                    children: [
                        { path: '', loadComponent: loadCategoryContentViewComponent },
                        { path: ':categoryId', loadComponent: loadCategoryContentViewComponent },
                        { path: ':categoryId/:vodId', loadComponent: loadStalkerContentDetailComponent },
                    ],
                },
                {
                    path: 'series',
                    data: { contentType: 'series' },
                    providers: provideStalkerCatalogFacade('series'),
                    children: [
                        { path: '', loadComponent: loadCategoryContentViewComponent },
                        { path: ':categoryId', loadComponent: loadCategoryContentViewComponent },
                        { path: ':categoryId/:serialId', loadComponent: loadStalkerContentDetailComponent },
                    ],
                },
                {
                    path: 'recently-added',
                    data: { contentType: 'vod' },
                    providers: provideStalkerCatalogFacade('vod', {
                        newestFirstTitle: 'PORTALS.SIDEBAR.RECENTLY_ADDED',
                    }),
                    children: [
                        { path: '', loadComponent: loadCategoryContentViewComponent },
                        { path: ':categoryId/:vodId', loadComponent: loadStalkerContentDetailComponent },
                    ],
                },
                {
                    // Search results are the movie list filtered by the
                    // portal; the search text travels in the address (?q=).
                    path: 'search',
                    redirectTo: 'vod',
                },
            ],
        },
    ];
}
