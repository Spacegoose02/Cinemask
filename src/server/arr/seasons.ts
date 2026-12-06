import { and, eq, inArray } from 'drizzle-orm';
import fs from 'node:fs';
import type { AppContext } from '../context.js';
import { libraryEpisodes, libraryItems, monitored, monitoredEpisodes } from '../db/schema.js';

/**
 * Shows numbered by year. TMDB lists some long-running shorts (Looney Tunes, Popeye, Tom and Jerry)
 * as Season 1, 2, 3…, while TheTVDB, Plex, Sonarr and most libraries on disk file them by the year
 * they came out ("Season 1936", S1936E05). Cinemask keeps TMDB's numbers in its own tables and
 * translates at the edges: a release or file named by year is matched to the TMDB episode, and a
 * show whose library is already filed by year keeps being filed that way.
 */

export interface SeasonEp {
  season: number;
  episode: number;
}

export interface YearSeasons {
  /** The year season and episode a TMDB episode is filed under, or null when it has no air date. */
  toDisk(season: number, episode: number): SeasonEp | null;
  /** The TMDB episode a year season and episode ("S1936E05") stands for, or null when none fits. */
  fromDisk(season: number, episode: number): SeasonEp | null;
}

export const isYearSeason = (n: number | null | undefined): n is number => typeof n === 'number' && n >= 1900 && n <= 2099;

const key = (season: number, episode: number) => `${season}:${episode}`;
const norm = (t: string | null | undefined) =>
  (t ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '');

/** A season folder named by year: "Season 1936", "S1936", "1936". */
export const YEAR_FOLDER = /^(?:(?:season|series|s)[\s._-]*)?((?:19|20)\d{2})$/i;

type TmdbEpisode = { season: number; episode: number; title: string | null; airDate: string | null };

/**
 * Works out the year numbering of a show from TMDB's episodes: each episode goes in the year it first
 * aired. Where the media server already lists the episode by year under the same title, that number
 * wins; the others are numbered in air date order within their year, as TheTVDB does. Null when
 * TMDB already numbers the show by year (nothing to translate).
 */
export function buildYearSeasons(episodes: TmdbEpisode[], known: { season: number; episode: number; title: string | null }[] = []): YearSeasons | null {
  const regular = episodes.filter((e) => e.season > 0);
  if (!regular.length || regular.some((e) => isYearSeason(e.season))) return null;
  const toDisk = new Map<string, SeasonEp>();
  const fromDisk = new Map<string, SeasonEp>();
  const link = (e: SeasonEp, d: SeasonEp) => {
    if (toDisk.has(key(e.season, e.episode)) || fromDisk.has(key(d.season, d.episode))) return;
    toDisk.set(key(e.season, e.episode), d);
    fromDisk.set(key(d.season, d.episode), { season: e.season, episode: e.episode });
  };
  // 1. Same title as an episode the media server already files by year.
  const byTitle = new Map<string, SeasonEp[]>();
  for (const k of known) {
    const t = norm(k.title);
    if (!isYearSeason(k.season) || !t) continue;
    byTitle.set(t, [...(byTitle.get(t) ?? []), { season: k.season, episode: k.episode }]);
  }
  const titleCount = new Map<string, number>();
  for (const e of regular) titleCount.set(norm(e.title), (titleCount.get(norm(e.title)) ?? 0) + 1);
  for (const e of regular) {
    const t = norm(e.title);
    const hits = t ? byTitle.get(t) : undefined;
    // Only a title that is unique on both sides is trusted.
    if (hits?.length === 1 && titleCount.get(t) === 1) link(e, hits[0]!);
  }
  // 2. Air date order within the year.
  const dated = regular
    .filter((e) => e.airDate && /^\d{4}-/.test(e.airDate))
    .sort((a, b) => a.airDate!.localeCompare(b.airDate!) || a.season - b.season || a.episode - b.episode);
  const rank = new Map<number, number>();
  for (const e of dated) {
    const year = Number(e.airDate!.slice(0, 4));
    const n = (rank.get(year) ?? 0) + 1;
    rank.set(year, n);
    link(e, { season: year, episode: n });
  }
  return {
    toDisk: (season, episode) => (season === 0 ? { season, episode } : (toDisk.get(key(season, episode)) ?? null)),
    fromDisk: (season, episode) => (season === 0 ? { season, episode } : (fromDisk.get(key(season, episode)) ?? null)),
  };
}

/** Episodes a media server lists for a show, filed by year. */
function serverYearEpisodes(ctx: AppContext, tmdbId: number) {
  return ctx.db
    .select({ season: libraryEpisodes.season, episode: libraryEpisodes.episode, title: libraryEpisodes.title })
    .from(libraryEpisodes)
    .innerJoin(libraryItems, eq(libraryItems.id, libraryEpisodes.libraryItemId))
    .where(and(eq(libraryItems.kind, 'show'), eq(libraryItems.tmdbId, tmdbId)))
    .all()
    .filter((e) => isYearSeason(e.season));
}

function tmdbEpisodes(ctx: AppContext, monitoredId: number): TmdbEpisode[] {
  return ctx.db
    .select({ season: monitoredEpisodes.season, episode: monitoredEpisodes.episode, title: monitoredEpisodes.title, airDate: monitoredEpisodes.airDate })
    .from(monitoredEpisodes)
    .where(eq(monitoredEpisodes.monitoredId, monitoredId))
    .all();
}

/** Whether the show's folder already holds season folders named by year. */
export function folderUsesYears(folder: string | null | undefined): boolean {
  if (!folder) return false;
  try {
    return fs.readdirSync(folder, { withFileTypes: true }).some((e) => e.isDirectory() && YEAR_FOLDER.test(e.name.trim()));
  } catch {
    return false;
  }
}

export interface SeasonNumbering {
  /** Translates between TMDB's numbers and year numbers; null when TMDB has no seasons to translate. */
  map: YearSeasons | null;
  /** The show is filed by year on disk or on the media server, so new files go in year folders too. */
  byYear: boolean;
}

/** How a monitored show is numbered: TMDB's seasons, or years (see the top of this file). */
export function seasonNumbering(ctx: AppContext, row: { id: number; kind: string; tmdbId: number; path: string | null }): SeasonNumbering {
  if (row.kind !== 'show' || !row.id) return { map: null, byYear: false };
  const server = serverYearEpisodes(ctx, row.tmdbId);
  const map = buildYearSeasons(tmdbEpisodes(ctx, row.id), server);
  return { map, byYear: Boolean(map) && (server.length > 0 || folderUsesYears(row.path)) };
}

/**
 * Media server episode keys ("season:episode") in TMDB's numbering, for many shows at once. Shows a
 * server files by year are translated through the monitored show's episode list; the rest pass as they are.
 */
export function serverKeyTranslator(ctx: AppContext, tmdbIds: number[]): (tmdbId: number, season: number, episode: number) => string {
  const maps = new Map<number, YearSeasons | null>();
  const ids = [...new Set(tmdbIds)];
  const rows = ids.length
    ? ids.length <= 500
      ? ctx.db.select({ id: monitored.id, tmdbId: monitored.tmdbId }).from(monitored).where(and(eq(monitored.kind, 'show'), inArray(monitored.tmdbId, ids))).all()
      : ctx.db.select({ id: monitored.id, tmdbId: monitored.tmdbId }).from(monitored).where(eq(monitored.kind, 'show')).all()
    : [];
  const monitoredId = new Map(rows.map((r) => [r.tmdbId, r.id]));
  const mapFor = (tmdbId: number) => {
    if (!maps.has(tmdbId)) {
      const id = monitoredId.get(tmdbId);
      maps.set(tmdbId, id ? buildYearSeasons(tmdbEpisodes(ctx, id), serverYearEpisodes(ctx, tmdbId)) : null);
    }
    return maps.get(tmdbId)!;
  };
  return (tmdbId, season, episode) => {
    if (!isYearSeason(season)) return key(season, episode);
    const hit = mapFor(tmdbId)?.fromDisk(season, episode);
    return hit ? key(hit.season, hit.episode) : key(season, episode);
  };
}
