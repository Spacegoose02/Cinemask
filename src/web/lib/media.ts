export type MediaKind = 'movie' | 'show';
export type Availability = 'on_server' | 'partial' | 'not_on_server' | 'not_available';

export interface AvailabilityInfo {
  status: Availability;
  resolution: string | null;
  servers: string[];
  /** Bytes on disk as the media server reports it; null when it doesn't say. */
  sizeBytes?: number | null;
  /** Movies not on the server only: showing in theaters, not out on streaming or disc yet. */
  inTheaters?: boolean;
}

/** A media server's name as people know it. */
export const serverName = (s: string) => ({ plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby', bingebandit: 'BingeBandit' })[s] ?? s;

export interface MediaCardData {
  kind: MediaKind;
  tmdbId: number | null;
  title: string;
  year: number | string | null;
  posterPath: string | null;
  availability?: AvailabilityInfo;
  resolution?: string | null;
  /** Bytes on disk (Library); otherwise availability.sizeBytes is used. */
  sizeBytes?: number | null;
  /** Plays on Plex/Jellyfin; a show counts once every episode has been played. */
  viewCount?: number | null;
  /** Library rows behind the card. A title with no TMDB match opens its library page through these. */
  itemIds?: number[];
}

/** Cards for titles that come from the media servers' own library, so they're on a server by definition. */
export const onServerCards = <T extends { resolution?: string | null; servers?: string[]; sizeBytes?: number | null; availability?: AvailabilityInfo }>(items: T[]): T[] =>
  items.map((i) => (i.availability ? i : { ...i, availability: { status: 'on_server', resolution: i.resolution ?? null, servers: i.servers ?? [], sizeBytes: i.sizeBytes ?? null } }));

/** Image URL for a poster value: a TMDB path, an https link, or an image held by Plex/Jellyfin/BingeBandit/the app (proxied). */
export const poster = (path: string | null | undefined, size: 'w185' | 'w342' | 'w500' | 'w780' | 'original' = 'w342') => {
  if (!path) return null;
  if (path.startsWith('/')) return `https://image.tmdb.org/t/p/${size}${path}`;
  if (path.startsWith('https://')) return path;
  if (/^(plex|jellyfin|bingebandit|bookbandit|local|abs):/.test(path)) {
    // The server shrinks and caches these, so a grid doesn't pull full-size covers off the media server.
    const w = size === 'w185' ? 185 : size === 'w342' ? 342 : size === 'w500' ? 500 : null;
    return `/api/images?src=${encodeURIComponent(path)}${w ? `&w=${w}` : ''}`;
  }
  return null;
};

export const STATUS_LABEL: Record<Availability, string> = {
  on_server: 'On server',
  partial: 'Partly on server',
  not_on_server: 'Not on server',
  not_available: 'Not available yet',
};

export const mediaPath = (kind: MediaKind, tmdbId: number) => `/${kind === 'movie' ? 'movie' : 'tv'}/${tmdbId}`;

/** Where a card goes: the title's page, or for a library title with no TMDB match, its library page. */
export const cardPath = (item: MediaCardData) => (item.tmdbId ? mediaPath(item.kind, item.tmdbId) : item.itemIds?.length ? `/library/item/${item.itemIds[0]}` : null);

/** "Meg Ryan" → "MR", for people TMDB has no photo of. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase())
    .slice(0, 2)
    .join('');
