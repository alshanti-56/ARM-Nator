/**
 * The one place for small app preferences (sort orders, view modes, volume,
 * settings). Values live in the app database under the `pref:` key prefix and
 * are held in memory so reads stay instant. `loadAppPreferences()` must finish
 * before the app starts; until then (and in tests, where there is no
 * database) reads and writes fall back to browser storage.
 */
const KEY_PREFIX = 'pref:';
const MIGRATION_FLAG = 'preferences-moved-to-database-v1';
const OLD_PLAYLIST_STORE_FLAG = 'playlist-storage-indexeddb-to-sqlite-v1';

interface PreferenceBridge {
    dbGetAppState(key: string): Promise<string | null>;
    dbSetAppState(key: string, value: string): Promise<unknown>;
    dbGetAppStateByPrefix?(prefix: string): Promise<{ key: string; value: string }[]>;
    dbDeleteAppState?(key: string): Promise<unknown>;
}

let cache: Map<string, string> | null = null;

function bridge(): PreferenceBridge | null {
    const electron = (globalThis as { electron?: Partial<PreferenceBridge> })
        .electron;
    return electron?.dbGetAppStateByPrefix && electron.dbDeleteAppState
        ? (electron as PreferenceBridge)
        : null;
}

function browserStorage(): Storage | null {
    try {
        return globalThis.localStorage ?? null;
    } catch {
        return null;
    }
}

function report(action: string, key: string) {
    return (error: unknown) =>
        console.error(`Failed to ${action} preference "${key}":`, error);
}

export const appPreferences = {
    getItem(key: string): string | null {
        if (cache) return cache.get(key) ?? null;
        return browserStorage()?.getItem(key) ?? null;
    },
    setItem(key: string, value: string): void {
        const text = String(value);
        if (!cache) {
            browserStorage()?.setItem(key, text);
            return;
        }
        if (cache.get(key) === text) return;
        cache.set(key, text);
        void bridge()
            ?.dbSetAppState(KEY_PREFIX + key, text)
            .catch(report('save', key));
    },
    removeItem(key: string): void {
        if (!cache) {
            browserStorage()?.removeItem(key);
            return;
        }
        if (!cache.delete(key)) return;
        void bridge()
            ?.dbDeleteAppState?.(KEY_PREFIX + key)
            .catch(report('remove', key));
    },
    /** Structured values such as the settings object. */
    getJson<T>(key: string): T | undefined {
        const raw = this.getItem(key);
        if (raw === null) return undefined;
        try {
            return JSON.parse(raw) as T;
        } catch {
            return undefined;
        }
    },
    setJson(key: string, value: unknown): void {
        if (value === undefined) this.removeItem(key);
        else this.setItem(key, JSON.stringify(value));
    },
    /** Every saved preference, for backups. */
    entries(): Record<string, string> {
        if (cache) return Object.fromEntries(cache);
        const storage = browserStorage();
        const result: Record<string, string> = {};
        for (let i = 0; storage && i < storage.length; i++) {
            const key = storage.key(i);
            if (key !== null) result[key] = storage.getItem(key) ?? '';
        }
        return result;
    },
};

/** Reads everything the old settings library kept in browser database storage. */
function readOldSettingsLibrary(): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
        if (typeof indexedDB === 'undefined') return resolve({});
        let request: IDBOpenDBRequest;
        try {
            request = indexedDB.open('ngStorage');
        } catch {
            return resolve({});
        }
        request.onupgradeneeded = () => {
            // It never existed: stop, so we don't create an empty database.
            request.transaction?.abort();
            resolve({});
        };
        request.onerror = () => resolve({});
        request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('localStorage')) {
                db.close();
                return resolve({});
            }
            const result: Record<string, unknown> = {};
            const store = db
                .transaction('localStorage', 'readonly')
                .objectStore('localStorage');
            const cursor = store.openCursor();
            cursor.onsuccess = () => {
                const current = cursor.result;
                if (!current) {
                    db.close();
                    return resolve(result);
                }
                const stored = current.value as { value?: unknown } | unknown;
                result[String(current.key)] =
                    stored && typeof stored === 'object' && 'value' in stored
                        ? (stored as { value?: unknown }).value
                        : stored;
                current.continue();
            };
            cursor.onerror = () => {
                db.close();
                resolve(result);
            };
        };
    });
}

function deleteBrowserDatabase(name: string): void {
    try {
        indexedDB?.deleteDatabase(name);
    } catch {
        /* Nothing to clean up. */
    }
}

/** One-time copy of preferences from browser storage into the database. */
async function migrateFromBrowserStorage(
    electron: PreferenceBridge,
    loaded: Map<string, string>
): Promise<void> {
    if ((await electron.dbGetAppState(MIGRATION_FLAG)) === '1') return;
    const copy = new Map<string, string>();
    const storage = browserStorage();
    for (let i = 0; storage && i < storage.length; i++) {
        const key = storage.key(i);
        const value = key === null ? null : storage.getItem(key);
        if (key !== null && value !== null) copy.set(key, value);
    }
    for (const [key, value] of Object.entries(await readOldSettingsLibrary())) {
        if (value !== undefined && value !== null)
            copy.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
    for (const [key, value] of copy) {
        if (loaded.has(key)) continue;
        await electron.dbSetAppState(KEY_PREFIX + key, value);
        loaded.set(key, value);
    }
    await electron.dbSetAppState(MIGRATION_FLAG, '1');
    // Everything is in the database now; retire the old copies.
    storage?.clear();
    deleteBrowserDatabase('ngStorage');
    if ((await electron.dbGetAppState(OLD_PLAYLIST_STORE_FLAG)) === '1')
        deleteBrowserDatabase('arm-nator');
}

/** Load saved preferences from the database. Call once, before the app starts. */
export async function loadAppPreferences(): Promise<void> {
    const electron = bridge();
    if (!electron || cache) return;
    try {
        const rows = (await electron.dbGetAppStateByPrefix?.(KEY_PREFIX)) ?? [];
        const loaded = new Map(
            rows.map((row) => [row.key.slice(KEY_PREFIX.length), row.value])
        );
        await migrateFromBrowserStorage(electron, loaded);
        cache = loaded;
    } catch (error) {
        // Keep working from browser storage rather than losing preferences.
        console.error('Failed to load preferences from the database:', error);
    }
}

/**
 * Apply a backup's preferences (keys not in it are kept). Resolves once they
 * are saved; returns how many were applied.
 */
export async function restoreAppPreferences(
    values: Record<string, unknown>
): Promise<number> {
    const electron = bridge();
    let count = 0;
    for (const [key, value] of Object.entries(values)) {
        if (typeof value !== 'string') continue;
        if (cache && electron) {
            cache.set(key, value);
            await electron.dbSetAppState(KEY_PREFIX + key, value);
        } else {
            appPreferences.setItem(key, value);
        }
        count++;
    }
    return count;
}
