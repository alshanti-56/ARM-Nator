import { app } from 'electron';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { getElectronConfigDirectory } from '@arm-nator/database';
import { databaseWorkerClient } from './database-worker-client';

export const WINDOW_BOUNDS = 'WINDOW_BOUNDS';
export const MPV_PLAYER_PATH = 'MPV_PLAYER_PATH';
export const MPV_PLAYER_ARGUMENTS = 'MPV_PLAYER_ARGUMENTS';
export const VLC_PLAYER_PATH = 'VLC_PLAYER_PATH';
export const VLC_PLAYER_ARGUMENTS = 'VLC_PLAYER_ARGUMENTS';
export const MPV_REUSE_INSTANCE = 'MPV_REUSE_INSTANCE';
export const VLC_REUSE_INSTANCE = 'VLC_REUSE_INSTANCE';
export type StoreType = {
    [WINDOW_BOUNDS]: Electron.Rectangle;
    [MPV_PLAYER_PATH]: string;
    [MPV_PLAYER_ARGUMENTS]: string;
    [VLC_PLAYER_PATH]: string;
    [VLC_PLAYER_ARGUMENTS]: string;
    [MPV_REUSE_INSTANCE]: boolean;
    [VLC_REUSE_INSTANCE]: boolean;
};
type StoreKey = keyof StoreType;

/** Main-process preferences live in the app database under this key prefix. */
const KEY_PREFIX = 'main:';
const KNOWN_KEYS: readonly StoreKey[] = [
    WINDOW_BOUNDS,
    MPV_PLAYER_PATH,
    MPV_PLAYER_ARGUMENTS,
    VLC_PLAYER_PATH,
    VLC_PLAYER_ARGUMENTS,
    MPV_REUSE_INSTANCE,
    VLC_REUSE_INSTANCE,
];

const cache = new Map<StoreKey, unknown>();
let loading: Promise<void> | null = null;

function persist(key: StoreKey, value: unknown): void {
    void databaseWorkerClient
        .request('DB_SET_APP_STATE', {
            key: KEY_PREFIX + key,
            value: JSON.stringify(value),
        })
        .catch((error) =>
            console.error(`Failed to save preference ${key}:`, error)
        );
}

/** The settings file these values lived in before they moved to the database. */
function legacyConfigFile(): string {
    return join(
        getElectronConfigDirectory() ?? app.getPath('userData'),
        'config.json'
    );
}

/** Copies the old settings file into the database once, then retires it. */
function migrateLegacyConfigFile(): void {
    const file = legacyConfigFile();
    if (!existsSync(file)) return;
    try {
        const legacy = JSON.parse(readFileSync(file, 'utf8')) as Record<
            string,
            unknown
        >;
        for (const key of KNOWN_KEYS) {
            if (legacy[key] === undefined || cache.has(key)) continue;
            cache.set(key, legacy[key]);
            persist(key, legacy[key]);
        }
        renameSync(file, `${file}.moved-to-database`);
    } catch (error) {
        console.error('Failed to move the old settings file:', error);
    }
}

/** Load before the first window opens, so saved size and players apply. */
export function loadMainPreferences(): Promise<void> {
    loading ??= (async () => {
        try {
            const rows = (await databaseWorkerClient.request(
                'DB_GET_APP_STATE_PREFIX',
                { prefix: KEY_PREFIX }
            )) as { key: string; value: string }[];
            for (const row of rows ?? []) {
                const key = row.key.slice(KEY_PREFIX.length) as StoreKey;
                if (!KNOWN_KEYS.includes(key)) continue;
                try {
                    cache.set(key, JSON.parse(row.value));
                } catch {
                    /* A damaged value falls back to the default. */
                }
            }
        } catch (error) {
            console.error('Failed to load preferences:', error);
        }
        migrateLegacyConfigFile();
    })();
    return loading;
}

/** Same shape as the old settings-file store; values are kept in the database. */
export const store = {
    get<K extends StoreKey>(
        key: K,
        defaultValue?: StoreType[K]
    ): StoreType[K] | undefined {
        return cache.has(key) ? (cache.get(key) as StoreType[K]) : defaultValue;
    },
    set<K extends StoreKey>(key: K, value: StoreType[K]): void {
        if (JSON.stringify(cache.get(key)) === JSON.stringify(value)) return;
        cache.set(key, value);
        persist(key, value);
    },
};
