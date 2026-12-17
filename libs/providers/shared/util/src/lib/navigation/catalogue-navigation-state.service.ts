import { Injectable } from '@angular/core';
import { CatalogueNavigationMemory } from './catalogue-navigation-state';

@Injectable({ providedIn: 'root' })
export class CatalogueNavigationStateService extends CatalogueNavigationMemory {
    constructor() { super(); }
}
