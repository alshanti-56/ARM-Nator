import assert from "node:assert/strict";
import test from "node:test";
import { appPreferences, loadAppPreferences, restoreAppPreferences } from "./app-preferences";

function fakeBrowserStorage(initial: Record<string, string>): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
}

test("preferences move from browser storage into the database and stay there", async () => {
  const database = new Map<string, string>([["pref:volume", "0.4"]]);
  const browser = fakeBrowserStorage({ volume: "0.9", "sort-mode": "a-z" });
  const g = globalThis as Record<string, unknown>;
  g.localStorage = browser;
  // Before loading, reads fall back to browser storage.
  assert.equal(appPreferences.getItem("sort-mode"), "a-z");
  g.electron = {
    dbGetAppState: async (k: string) => database.get(k) ?? null,
    dbSetAppState: async (k: string, v: string) => void database.set(k, v),
    dbGetAppStateByPrefix: async (p: string) =>
      [...database].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value })),
    dbDeleteAppState: async (k: string) => void database.delete(k),
  };
  await loadAppPreferences();
  // A value already in the database wins over the old browser copy.
  assert.equal(appPreferences.getItem("volume"), "0.4");
  assert.equal(appPreferences.getItem("sort-mode"), "a-z");
  assert.equal(database.get("pref:sort-mode"), "a-z");
  assert.equal(database.get("preferences-moved-to-database-v1"), "1");
  assert.equal(browser.length, 0);

  appPreferences.setJson("settings", { theme: "dark" });
  appPreferences.removeItem("sort-mode");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(appPreferences.getJson("settings"), { theme: "dark" });
  assert.equal(database.get("pref:settings"), '{"theme":"dark"}');
  assert.equal(database.has("pref:sort-mode"), false);
  assert.equal(browser.length, 0);

  assert.equal(await restoreAppPreferences({ volume: "1", bad: 5 }), 1);
  assert.equal(database.get("pref:volume"), "1");
  assert.deepEqual(Object.keys(appPreferences.entries()).sort(), ["settings", "volume"]);
  delete g.electron;
  delete g.localStorage;
});
