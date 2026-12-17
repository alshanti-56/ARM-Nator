import type { StalkerCatalogRow } from "@arm-nator/providers/stalker/data-access";

/** Portals often give artwork as a path relative to the portal address. */
function resolveArtworkUrl(
  value: unknown,
  portalUrl: string | undefined,
): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const artwork = value.trim();
  if (!portalUrl || /^https?:\/\//i.test(artwork)) return artwork;
  try {
    return new URL(artwork, portalUrl).toString();
  } catch {
    return artwork;
  }
}

/** The best poster or logo a Stalker row offers, as a full address. */
export function stalkerRowArtwork(
  row: StalkerCatalogRow,
  portalUrl: string | undefined,
): string | undefined {
  const info =
    row.info && typeof row.info === "object"
      ? (row.info as { movie_image?: unknown })
      : undefined;
  return [
    info?.movie_image,
    row.cover,
    row.screenshot_uri,
    row.logo,
    row["movie_image"],
    row["stream_icon"],
  ].reduce<string | undefined>(
    (found, candidate) => found ?? resolveArtworkUrl(candidate, portalUrl),
    undefined,
  );
}

/** A Stalker row's display name. */
export function stalkerRowTitle(row: StalkerCatalogRow): string {
  return String(row.title ?? row.o_name ?? row.name ?? "");
}
