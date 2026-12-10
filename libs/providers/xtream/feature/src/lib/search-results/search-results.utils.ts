/* eslint-disable max-lines */


import {
    XtreamSearchResultItem,
} from "@arm-nator/providers/xtream/data-access";
import {
    normalizeTitleKeys,
} from "@arm-nator/shared/interfaces";

export interface GlobalSearchResultGroup {
  playlistId: string;
  playlistName: string;
  items: XtreamSearchResultItem[];
}

export interface TmdbStructuredSearchQuery {
  titleQuery: string;
  actorQuery: string;
  year: number | null;
  genres: string[];
}

export const GLOBAL_SEARCH_PAGE_SIZE = 100;
export const PLAYLIST_SEARCH_PAGE_SIZE = 50;
export const TMDB_SEARCH_MIN_LENGTH = 2;

export function resultIdentity(item: XtreamSearchResultItem): string {
  return `${item.playlist_id ?? ""}:${item.type}:${item.xtream_id}`;
}

export function titleMatchesSearch(title: string, query: string): boolean {
  const wanted = normalizeTitleKeys(query).base;
  if (!wanted) {
    return true;
  }
  const candidate = normalizeTitleKeys(title);
  return candidate.exact.includes(wanted) || candidate.base.includes(wanted);
}

export function mergeSearchResults(
  primary: XtreamSearchResultItem[],
  additional: XtreamSearchResultItem[],
): XtreamSearchResultItem[] {
  const seen = new Set(primary.map(resultIdentity));
  return [
    ...primary,
    ...additional.filter((item) => {
      const key = resultIdentity(item);
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    }),
  ];
}

export function groupResultsByPlaylistId(
  items: XtreamSearchResultItem[],
): GlobalSearchResultGroup[] {
  const groups = new Map<string, GlobalSearchResultGroup>();

  for (const item of items) {
    const playlistId = String(item.playlist_id ?? "unknown");
    const playlistName = String(item.playlist_name ?? playlistId);
    const group = groups.get(playlistId) ?? {
      playlistId,
      playlistName,
      items: [],
    };
    group.items.push(item);
    groups.set(playlistId, group);
  }

  return [...groups.values()];
}
