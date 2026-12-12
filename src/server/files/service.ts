import { and, eq, isNotNull } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../context.js';
import { media, monitored, monitoredEpisodes, type MediaKind } from '../db/schema.js';
import { findVideos } from '../arr/importer.js';
import type { MonitoredRow } from '../arr/monitor.js';
import { renderName } from '../arr/naming.js';
import { parseRelease, VIDEO_EXTENSIONS } from '../arr/parser.js';
import { insideRoot } from '../lib/paths.js';
import { listRoots, rootOf } from '../arr/roots.js';
import { discard } from './recycle.js';
import { isYearSeason, seasonNumbering, type SeasonNumbering } from '../arr/seasons.js';

export { insideRoot };

/**
 * File management for monitored titles: list, adopt existing files, rename to the naming
 * templates and delete. Every path is checked against the configured media root (after
 * resolving symlinks) so a bad template or a tampered row can never touch anything else.
 */

/** The media root a title lives in: its chosen root folder, or the main Movies or TV folder. */
export function rootFor(ctx: AppContext, row: Pick<MonitoredRow, 'kind' | 'rootId'>): string {
  return rootOf(ctx, row).path;
}

/**
 * Moves a title's folder into another root folder (Kids Movies → Movies, say) and points every
 * tracked file at its new place. Renames on the same disk; copies then deletes across disks.
 * A folder Cinemask hasn't recorded (a title imported from Plex, or not managed at all) is found
 * by name first. A row with id 0 (from titleOnDisk) is only moved on disk.
 */
export function moveToRoot(ctx: AppContext, row: MonitoredRow, rootId: string): MonitoredRow {
  if (!row.path || !fs.existsSync(row.path)) {
    const found = locateFolder(ctx, row);
    if (found) row = { ...row, path: found.folder, rootId: found.rootId === 'default' ? null : found.rootId };
  }
  const from = rootFor(ctx, row);
  const to = rootFor(ctx, { kind: row.kind, rootId });
  const next = rootId === 'default' ? null : rootId;
  const save = (values: Partial<MonitoredRow>) => (row.id ? ctx.db.update(monitored).set(values).where(eq(monitored.id, row.id)).returning().get() : { ...row, ...values });
  if (!row.path || !fs.existsSync(row.path) || from === to) {
    // Nothing on disk yet (or same place): new downloads just go to the new folder.
    return save({ rootId: next, path: row.path && from !== to ? null : row.path });
  }
  assertInside(from, row.path);
  const dest = path.join(to, path.basename(row.path));
  assertInside(to, dest);
  if (fs.existsSync(dest)) throw new Error(`${dest} already exists`);
  fs.mkdirSync(to, { recursive: true });
  try {
    fs.renameSync(row.path, dest);
  } catch {
    fs.cpSync(row.path, dest, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    fs.rmSync(row.path, { recursive: true });
  }
  return repoint(ctx, row, dest, rootId);
}

/** Points a title and its tracked files at the folder it now sits in, in root folder rootId. */
function repoint(ctx: AppContext, row: MonitoredRow, dest: string, rootId: string): MonitoredRow {
  const from = row.path!;
  const moved = (p: string | null) => (p && (p === from || p.startsWith(`${from}${path.sep}`)) ? path.join(dest, path.relative(from, p)) : p);
  const values = { rootId: rootId === 'default' ? null : rootId, path: dest, filePath: moved(row.filePath) };
  if (!row.id) return { ...row, ...values };
  for (const e of episodesOf(ctx, row.id)) {
    if (e.filePath) ctx.db.update(monitoredEpisodes).set({ filePath: moved(e.filePath) }).where(eq(monitoredEpisodes.id, e.id)).run();
  }
  return ctx.db.update(monitored).set(values).where(eq(monitored.id, row.id)).returning().get()!;
}

/**
 * A title whose folder was moved outside Cinemask, such as by BingeBandit's "Move to library"
 * (Movies → Kids Movies), is found again in whichever root folder holds it now: first by the
 * folder's own name, then the way locateFolder looks. Its root folder, path and tracked files
 * follow, so upgrades land beside it rather than in the old folder. Unchanged when the folder is
 * still there or can't be found.
 */
export function followMovedFolder(ctx: AppContext, row: MonitoredRow): MonitoredRow {
  if (!row.path || fs.existsSync(row.path)) return row;
  const name = path.basename(row.path);
  let found: { folder: string; rootId: string } | null = null;
  for (const r of listRoots(ctx, row.kind)) {
    const folder = path.join(r.path, name);
    if (insideRoot(r.path, folder) && fs.existsSync(folder)) {
      found = { folder, rootId: r.id };
      break;
    }
  }
  found ??= locateFolder(ctx, row);
  return found ? repoint(ctx, row, found.folder, found.rootId) : row;
}

/** Runs followMovedFolder over every title with a folder; returns how many moved. */
export function followMovedFolders(ctx: AppContext): number {
  let n = 0;
  for (const row of ctx.db.select().from(monitored).where(isNotNull(monitored.path)).all()) {
    try {
      if (followMovedFolder(ctx, row) !== row) n++;
    } catch {
      // A folder that can't be read is looked for again next sync.
    }
  }
  return n;
}

export function assertInside(root: string, target: string) {
  if (!insideRoot(root, target)) throw new Error(`Refusing to touch ${target}: it is outside ${root}`);
}

/** Removes empty folders from dir upwards, stopping at the media root. */
function pruneEmpty(root: string, dir: string) {
  let cur = dir;
  while (insideRoot(root, cur) && fs.existsSync(cur)) {
    if (fs.readdirSync(cur).length) return;
    fs.rmdirSync(cur);
    cur = path.dirname(cur);
  }
}

/** Extras named the Plex way ("Movie-trailer.mkv", or in a "Trailers" or "Featurettes" folder) sit next to a movie on purpose; they aren't the movie. */
const EXTRA_FILE = /-(trailer|teaser|featurette|behindthescenes|deleted|interview|scene|short|other|sample)$/i;
const EXTRA_DIR = /^(trailers|featurettes|behind the scenes|deleted scenes|interviews|scenes|shorts|other|extras|samples?)$/i;
export const isExtra = (folder: string, file: string) => EXTRA_FILE.test(path.basename(file, path.extname(file))) || path.relative(folder, file).split(path.sep).slice(0, -1).some((d) => EXTRA_DIR.test(d));

const sizeOf = (p: string | null) => {
  try {
    return p ? fs.statSync(p).size : null;
  } catch {
    return null;
  }
};

export interface FileEntry {
  path: string;
  quality: string | null;
  size: number | null;
  exists: boolean;
  season?: number;
  episodes?: number[];
}

/** Files the app tracks for a title. Multi-episode files are listed once. */
export function listFiles(ctx: AppContext, row: MonitoredRow): { folder: string | null; files: FileEntry[]; totalSize: number } {
  const files: FileEntry[] = [];
  if (row.kind === 'movie') {
    if (row.filePath) files.push({ path: row.filePath, quality: row.fileQuality, size: sizeOf(row.filePath), exists: fs.existsSync(row.filePath) });
  } else {
    const byPath = new Map<string, FileEntry>();
    for (const e of episodesOf(ctx, row.id)) {
      if (!e.filePath) continue;
      const f = byPath.get(e.filePath);
      if (f) f.episodes!.push(e.episode);
      else byPath.set(e.filePath, { path: e.filePath, quality: e.fileQuality, size: sizeOf(e.filePath), exists: fs.existsSync(e.filePath), season: e.season, episodes: [e.episode] });
    }
    files.push(...byPath.values());
  }
  return { folder: row.path, files, totalSize: files.reduce((n, f) => n + (f.size ?? 0), 0) };
}

const episodesOf = (ctx: AppContext, monitoredId: number) =>
  ctx.db.select().from(monitoredEpisodes).where(eq(monitoredEpisodes.monitoredId, monitoredId)).orderBy(monitoredEpisodes.season, monitoredEpisodes.episode).all();

/** The folder a title belongs in under the current naming settings. */
export function expectedFolder(ctx: AppContext, row: MonitoredRow): string {
  const naming = ctx.settings.get('naming');
  const root = rootFor(ctx, row);
  return row.kind === 'movie'
    ? path.join(root, renderName(naming.movieFolder, { movieTitle: row.title, year: row.year, tmdbId: row.tmdbId }))
    : path.join(root, renderName(naming.seriesFolder, { seriesTitle: row.title, year: row.year, tmdbId: row.tmdbId }));
}

export const folderKey = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');

/**
 * Finds a title's existing folder when it isn't named the way Cinemask would name it, such as
 * "Paddington (2014) {tmdb-116149}" or "Paddington.2014.1080p", in any root folder of its kind.
 * A folder carrying the TMDB id wins; otherwise the name must start with the title and, when
 * the year is known, contain it.
 */
/**
 * Folder names in each library root, with each name's match key worked out once. A root can hold
 * thousands of folders on a network share, and Node's directory reads block, so read-only lookups
 * (a page of posters asks for each one) use this listing instead of the disk. Once a listing is
 * older than LISTING_TTL_MS it is still used, and a fresh one is read in the background, so no
 * request ever waits on the share. Anything about to change files reads the disk fresh.
 */
interface RootListing {
  at: number;
  dirs: string[];
  keys: Map<string, string>;
  refreshing?: boolean;
}
const rootListings = new Map<string, RootListing>();
const LISTING_TTL_MS = 15_000;

function makeListing(rootPath: string, dirs: string[]): RootListing {
  const ok = dirs.filter((d) => insideRoot(rootPath, path.join(rootPath, d)));
  return { at: Date.now(), dirs: ok, keys: new Map(ok.map((d) => [d, folderKey(d)])) };
}

function refreshListing(rootPath: string, hit: RootListing) {
  if (hit.refreshing) return;
  hit.refreshing = true;
  fs.promises
    .readdir(rootPath, { withFileTypes: true })
    .then((entries) => rootListings.set(rootPath, makeListing(rootPath, entries.filter((e) => e.isDirectory()).map((e) => e.name))))
    .catch(() => rootListings.delete(rootPath))
    .finally(() => {
      hit.refreshing = false;
    });
}

/** For tests: forget the root listings above. */
export function forgetRootListings() {
  rootListings.clear();
}

function rootListing(rootPath: string, cached: boolean): RootListing | null {
  const hit = cached ? rootListings.get(rootPath) : undefined;
  if (hit) {
    if (Date.now() - hit.at >= LISTING_TTL_MS) refreshListing(rootPath, hit);
    return hit;
  }
  let listing: RootListing;
  try {
    listing = makeListing(
      rootPath,
      fs
        .readdirSync(rootPath, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name),
    );
  } catch {
    rootListings.delete(rootPath);
    return null;
  }
  rootListings.set(rootPath, listing);
  return listing;
}

/**
 * Finds a title's folder in the library roots. `cached` uses the root listings above, for
 * read-only lookups; anything about to change files reads the disk fresh.
 */
export function locateFolder(ctx: AppContext, row: MonitoredRow, cached = false): { folder: string; rootId: string } | null {
  const expected = expectedFolder(ctx, row);
  // One stat, always fresh, so a folder Cinemask just made or moved shows at once.
  if (fs.existsSync(expected)) return { folder: expected, rootId: row.rootId ?? 'default' };
  const title = folderKey(row.title);
  if (!title) return null;
  const idTag = new RegExp(`(tmdb(id)?[-= ]?${row.tmdbId})(?!\\d)`, 'i');
  // TMDB's year and the folder's can be a year apart (a pilot aired the December before, say).
  const years = row.year ? [row.year, row.year - 1, row.year + 1].map(String) : [];
  let byName: { folder: string; rootId: string } | null = null;
  const roots = listRoots(ctx, row.kind);
  // The title's own root first.
  roots.sort((a, b) => Number(b.id === (row.rootId ?? 'default')) - Number(a.id === (row.rootId ?? 'default')));
  for (const r of roots) {
    const listing = rootListing(r.path, cached);
    if (!listing) continue;
    for (const name of listing.dirs) {
      if (idTag.test(name)) return { folder: path.join(r.path, name), rootId: r.id };
      if (byName) continue;
      const key = listing.keys.get(name)!;
      if ((key === title || key.startsWith(`${title} `)) && (!row.year || key === title || key.slice(title.length).split(' ').some((w) => years.includes(w)))) byName = { folder: path.join(r.path, name), rootId: r.id };
    }
  }
  return byName;
}

/**
 * Whether a folder name is this title's own folder and nothing else: the title, then only a year
 * within one of the title's ("CIA (2025)" for a show TMDB dates 2026) and id tags carrying this
 * title's TMDB id. Stricter than locateFolder's by-name match, which also takes "CIA Declassified
 * (2025)" or "Paddington.2014.1080p": this one is safe to file new downloads into and to merge.
 */
export function isTitleFolder(row: Pick<MonitoredRow, 'title' | 'year' | 'tmdbId'>, name: string, key = folderKey(name), title = folderKey(row.title)): boolean {
  if (!title || (key !== title && !key.startsWith(`${title} `))) return false;
  const rest = key.slice(title.length).split(' ').filter(Boolean);
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i]!;
    const tag = /^(tmdb|tvdb|imdb)(id)?$/.exec(w);
    if (tag) {
      const id = rest[i + 1];
      if (!id || !/^(tt)?\d+$/.test(id)) return false;
      if (tag[1] === 'tmdb' && Number(id) !== row.tmdbId) return false;
      i++;
      continue;
    }
    if (/^(19|20)\d{2}$/.test(w) && (!row.year || Math.abs(Number(w) - row.year) <= 1)) continue;
    return false;
  }
  return true;
}

/** The folders monitored titles have as their own. */
export const claimedFolders = (ctx: AppContext) =>
  new Set(ctx.db.select({ path: monitored.path }).from(monitored).where(isNotNull(monitored.path)).all().map((r) => path.resolve(r.path!)));

/**
 * Every folder in the title's roots that is the title's own (see isTitleFolder): normally one, but
 * a show whose year TMDB changed can end up in "CIA (2025)" and "CIA (2026)". The folder the current
 * naming gives comes first, then ones tagged with the TMDB id. Folders another monitored title has
 * as its own are left out, so two shows of one name a year apart are never mixed up.
 */
export function titleFolders(ctx: AppContext, row: MonitoredRow, cached = false, claimed?: Set<string>): { folder: string; rootId: string }[] {
  const taken = claimed ?? claimedFolders(ctx);
  const mine = row.path ? path.resolve(row.path) : null;
  const expected = path.resolve(expectedFolder(ctx, row));
  const out: { folder: string; rootId: string; rank: number }[] = [];
  const title = folderKey(row.title);
  for (const r of listRoots(ctx, row.kind)) {
    const listing = rootListing(r.path, cached);
    if (!listing) continue;
    for (const name of listing.dirs) {
      // Match keys were worked out with the listing: a check per folder is a string comparison.
      const key = listing.keys.get(name)!;
      if (!key.startsWith(title) || !isTitleFolder(row, name, key, title)) continue;
      const folder = path.join(r.path, name);
      if (taken.has(path.resolve(folder)) && path.resolve(folder) !== mine) continue;
      out.push({ folder, rootId: r.id, rank: path.resolve(folder) === expected ? 0 : /\b(tmdb|tvdb|imdb)/i.test(name) ? 1 : 2 });
    }
  }
  return out.sort((a, b) => a.rank - b.rank).map(({ folder, rootId }) => ({ folder, rootId }));
}

/**
 * The folder for a season inside a show's folder. One already there for that season ("Season 1",
 * "Season 01", "S01", "Specials") is used over the template's name, so a season is never split
 * across two folders because the naming setting pads the number differently from the library.
 */
export function seasonDir(showDir: string, rendered: string, season: number): string {
  const want = path.join(showDir, rendered);
  if (!rendered || fs.existsSync(want)) return want;
  try {
    const hit = fs
      .readdirSync(showDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && seasonOfFolder(e.name) === season)
      .map((e) => e.name)
      .sort()[0];
    if (hit) return path.join(showDir, hit);
  } catch {
    // No show folder yet: the template's name it is.
  }
  return want;
}

/**
 * A title as it sits on disk: its monitored row with the folder filled in when one is found. For a
 * title Cinemask doesn't manage, a stand-in row built from its details, so its folder and trailers
 * can still be shown. Null when there's no folder.
 */
export function titleOnDisk(ctx: AppContext, kind: MediaKind, tmdbId: number, cached = true): MonitoredRow | null {
  let row = ctx.db.select().from(monitored).where(and(eq(monitored.kind, kind), eq(monitored.tmdbId, tmdbId))).get() ?? null;
  if (!row) {
    const m = ctx.db.select().from(media).where(and(eq(media.kind, kind), eq(media.tmdbId, tmdbId))).get();
    if (!m) return null;
    row = { id: 0, kind, tmdbId, title: m.title, year: m.year, rootId: null, path: null, filePath: null, fileQuality: null } as MonitoredRow;
  }
  if (row.path && fs.existsSync(row.path)) return row;
  const found = locateFolder(ctx, row, cached);
  return found ? { ...row, path: found.folder, rootId: found.rootId === 'default' ? null : found.rootId } : null;
}

/**
 * Finds video files already in the title's folder and links them to the movie or episodes,
 * so existing libraries can be managed without re-downloading. Tracked files that vanished
 * from disk are forgotten.
 */
/** The season a folder stands for: "Season 2", "S02", "Series 2", "Season 1936" or "Specials" (0). */
export function seasonOfFolder(name: string): number | null {
  // "Season 1936" for shows filed by year (Looney Tunes).
  const m = /^(?:season|series|s)[\s._-]*((?:19|20)\d{2}|\d{1,3})\b/i.exec(name.trim()) ?? /\bseason[\s._-]*((?:19|20)\d{2}|\d{1,3})\b/i.exec(name);
  if (m) return Number(m[1]);
  return /^specials?$/i.test(name.trim()) ? 0 : null;
}

/**
 * Episode numbers from a file name with no season in it: "E05", "Ep 5", "Episode 5", and, when
 * allowBareNumber (the file sits in a season folder), "05 - Title".
 */
export function episodeOfFile(file: string, allowBareNumber = true): number[] {
  const name = path.basename(file, path.extname(file));
  const tagged = [...name.matchAll(/(?<![a-z])(?:e|ep|episode)[\s._-]*(\d{1,3})(?![0-9])/gi)].map((m) => Number(m[1]));
  if (tagged.length) return [...new Set(tagged)];
  const lead = allowBareNumber ? /^(\d{1,3})(?:[\s._]*-|[\s._]+|$)/.exec(name) : null;
  return lead ? [Number(lead[1])] : [];
}

export function scanFolder(ctx: AppContext, row: MonitoredRow): { found: number; missing: number; folder: string; exists: boolean } {
  const located = row.path ? null : locateFolder(ctx, row);
  if (located && (located.rootId ?? 'default') !== (row.rootId ?? 'default')) {
    ctx.db.update(monitored).set({ rootId: located.rootId === 'default' ? null : located.rootId }).where(eq(monitored.id, row.id)).run();
    row = { ...row, rootId: located.rootId === 'default' ? null : located.rootId };
  }
  const root = rootFor(ctx, row);
  const folder = row.path ?? located?.folder ?? expectedFolder(ctx, row);
  assertInside(root, folder);
  const videos = findVideos(folder);
  let found = 0;
  let missing = 0;
  if (row.kind === 'movie') {
    if (row.filePath && !fs.existsSync(row.filePath)) {
      missing++;
      ctx.db.update(monitored).set({ filePath: null, fileQuality: null }).where(eq(monitored.id, row.id)).run();
    }
    const current = row.filePath && fs.existsSync(row.filePath) ? row.filePath : null;
    const movies = videos.filter((f) => !isExtra(folder, f));
    if (!current && movies.length) {
      const file = movies.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0]!;
      ctx.db.update(monitored).set({ path: folder, filePath: file, fileQuality: parseRelease(path.basename(file)).quality }).where(eq(monitored.id, row.id)).run();
      found++;
    }
  } else {
    for (const e of episodesOf(ctx, row.id)) {
      if (e.filePath && !fs.existsSync(e.filePath)) {
        missing++;
        ctx.db.update(monitoredEpisodes).set({ filePath: null, fileQuality: null }).where(eq(monitoredEpisodes.id, e.id)).run();
      }
    }
    const numbering = seasonNumbering(ctx, { ...row, path: folder });
    for (const file of videos) {
      const p = parseRelease(path.basename(file));
      // Fall back to the season folder name ("Season 2", "Specials") when the file name has no
      // season, and to "E05", "Episode 5" or (in a season folder) "05 - Title" for the episode.
      const folderSeason = path.dirname(file) === folder ? null : seasonOfFolder(path.basename(path.dirname(file)));
      const season = p.season ?? folderSeason;
      const episodes = p.episodes.length ? p.episodes : season !== null ? episodeOfFile(file, folderSeason !== null) : [];
      if (season === null || !episodes.length) continue;
      for (const n of episodes) {
        // Filed by year ("Season 1936/… S1936E05"): the TMDB episode it stands for.
        const tmdb = isYearSeason(season) ? numbering.map?.fromDisk(season, n) : { season, episode: n };
        if (!tmdb) continue;
        const e = ctx.db.select().from(monitoredEpisodes).where(and(eq(monitoredEpisodes.monitoredId, row.id), eq(monitoredEpisodes.season, tmdb.season), eq(monitoredEpisodes.episode, tmdb.episode))).get();
        if (!e || (e.filePath && fs.existsSync(e.filePath))) continue;
        ctx.db.update(monitoredEpisodes).set({ filePath: file, fileQuality: p.quality }).where(eq(monitoredEpisodes.id, e.id)).run();
        found++;
      }
    }
    if (videos.length) ctx.db.update(monitored).set({ path: folder }).where(eq(monitored.id, row.id)).run();
  }
  return { found, missing, folder, exists: fs.existsSync(folder) };
}

export interface RenameItem {
  from: string;
  to: string;
}

type EpisodeRow = typeof monitoredEpisodes.$inferSelect;

/** Where a file holding these episodes is filed: by year when the show is (see arr/seasons.ts), else TMDB's season. */
function filedAs(numbering: SeasonNumbering, eps: EpisodeRow[]): { season: number; episodes: number[] } {
  const onDisk = numbering.byYear && numbering.map ? eps.map((e) => numbering.map!.toDisk(e.season, e.episode)) : [];
  return onDisk.length && onDisk.every((d) => d && d.season === onDisk[0]!.season)
    ? { season: onDisk[0]!.season, episodes: onDisk.map((d) => d!.episode) }
    : { season: eps[0]!.season, episodes: eps.map((e) => e.episode) };
}

function episodeValues(row: MonitoredRow, eps: EpisodeRow[], filed: { season: number; episodes: number[] }) {
  return {
    seriesTitle: row.title,
    year: row.year,
    season: filed.season,
    episodes: filed.episodes,
    episodeTitle: eps.length === 1 ? eps[0]!.title : eps.map((e) => e.title).join(' + '),
    quality: eps[0]!.fileQuality,
    airDate: eps[0]!.airDate,
    tmdbId: row.tmdbId,
  };
}

function filesByPath(ctx: AppContext, row: MonitoredRow) {
  const byPath = new Map<string, EpisodeRow[]>();
  for (const e of episodesOf(ctx, row.id)) if (e.filePath) byPath.set(e.filePath, [...(byPath.get(e.filePath) ?? []), e]);
  return byPath;
}

/** What renaming to the current naming settings would change. Nothing is touched. */
export function renamePreview(ctx: AppContext, row: MonitoredRow): RenameItem[] {
  const naming = ctx.settings.get('naming');
  const folder = expectedFolder(ctx, row);
  const out: RenameItem[] = [];
  if (row.kind === 'movie') {
    if (!row.filePath) return out;
    const name = renderName(naming.movieFile, { movieTitle: row.title, year: row.year, quality: row.fileQuality, tmdbId: row.tmdbId });
    const to = path.join(folder, `${name}${path.extname(row.filePath).toLowerCase()}`);
    if (to !== row.filePath) out.push({ from: row.filePath, to });
    return out;
  }
  // A show filed by year keeps its year folders ("Season 1936"), whatever TMDB numbers it.
  const numbering = seasonNumbering(ctx, { ...row, path: row.path ?? folder });
  for (const [from, eps] of filesByPath(ctx, row)) {
    const values = episodeValues(row, eps, filedAs(numbering, eps));
    const to = path.join(folder, renderName(naming.seasonFolder, values), `${renderName(naming.episodeFile, values)}${path.extname(from).toLowerCase()}`);
    if (to !== from) out.push({ from, to });
  }
  return out;
}

/**
 * Episode files in the wrong season folder of a show filed by year: Looney Tunes episodes put in
 * "Season 07" when the library has "Season 1936". Each moves to its year folder inside the show's
 * current folder (renamed to the episode naming when renaming is on); nothing else about the show moves.
 */
export function seasonFolderFixes(ctx: AppContext, row: MonitoredRow): RenameItem[] {
  if (row.kind !== 'show' || !row.path) return [];
  const numbering = seasonNumbering(ctx, row);
  if (!numbering.byYear || !numbering.map) return [];
  const naming = ctx.settings.get('naming');
  const out: RenameItem[] = [];
  for (const [from, eps] of filesByPath(ctx, row)) {
    const filed = filedAs(numbering, eps);
    if (!isYearSeason(filed.season)) continue; // no air date to go by: left where it is
    const dir = path.dirname(from);
    const current = path.resolve(dir) === path.resolve(row.path) ? null : seasonOfFolder(path.basename(dir));
    if (current === filed.season) continue;
    // The folder the season folders sit in: the show's own, even when the file is a level deeper.
    const showDir = current !== null ? path.dirname(dir) : dir;
    const values = episodeValues(row, eps, filed);
    const name = naming.renameFiles ? `${renderName(naming.episodeFile, values)}${path.extname(from).toLowerCase()}` : path.basename(from);
    out.push({ from, to: path.join(showDir, renderName(naming.seasonFolder, values), name) });
  }
  return out;
}

/** Subtitles and other files named after a video ("Episode.en.srt", "Episode.nfo"), which go where it goes. */
function sidecars(video: string): string[] {
  const dir = path.dirname(video);
  const stem = path.parse(video).name;
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name !== path.basename(video) && e.name.startsWith(`${stem}.`) && !VIDEO_EXTENSIONS.includes(path.extname(e.name).toLowerCase()))
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

/**
 * Moves files as planned, with their subtitles. When a copy of the episode is already at the
 * destination (the library had it, and a second copy was filed in the wrong folder), the larger one
 * stays and the other goes to the recycle bin; with the recycle bin off both are left alone.
 */
function moveFiles(ctx: AppContext, row: MonitoredRow, items: RenameItem[]): { renamed: number; replaced: number; errors: string[] } {
  const root = rootFor(ctx, row);
  const errors: string[] = [];
  let renamed = 0;
  let replaced = 0;
  const point = (from: string, to: string) => {
    if (row.kind === 'movie') ctx.db.update(monitored).set({ filePath: to }).where(eq(monitored.id, row.id)).run();
    else ctx.db.update(monitoredEpisodes).set({ filePath: to }).where(and(eq(monitoredEpisodes.monitoredId, row.id), eq(monitoredEpisodes.filePath, from))).run();
  };
  const info = { kind: row.kind, tmdbId: row.tmdbId, title: row.title, reason: 'Duplicate copy of an episode' };
  for (const { from, to } of items) {
    try {
      assertInside(root, from);
      assertInside(root, to);
      if (!fs.existsSync(from)) throw new Error(`${path.basename(from)} is missing on disk`);
      const extras = sidecars(from);
      if (fs.existsSync(to)) {
        if (path.resolve(to) === path.resolve(from)) continue;
        if (!ctx.settings.get('storage').recycleBin) throw new Error(`${path.basename(to)} already exists (turn on the recycle bin to keep the larger copy and set the other aside)`);
        if (fs.statSync(from).size <= fs.statSync(to).size) {
          // The copy already in place is as big or bigger: it stays, and the misfiled one is set aside.
          for (const p of [from, ...extras]) discard(ctx, root, p, info);
          point(from, to);
          pruneEmpty(root, path.dirname(from));
          replaced++;
          continue;
        }
        for (const p of [to, ...sidecars(to)]) discard(ctx, root, p, info);
        replaced++;
      }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      const fromStem = path.parse(from).name;
      const toStem = path.parse(to).name;
      for (const x of extras) {
        const dest = path.join(path.dirname(to), `${toStem}${path.basename(x).slice(fromStem.length)}`);
        assertInside(root, dest);
        if (!fs.existsSync(dest)) fs.renameSync(x, dest);
      }
      point(from, to);
      pruneEmpty(root, path.dirname(from));
      renamed++;
    } catch (err) {
      errors.push((err as Error).message);
    }
  }
  return { renamed, replaced, errors };
}

/** Applies a rename preview (or the chosen subset of it). Files stay on the same disk, so this is a move, not a copy. */
export function applyRename(ctx: AppContext, row: MonitoredRow, only?: string[]): { renamed: number; errors: string[] } {
  const items = renamePreview(ctx, row).filter((i) => !only || only.includes(i.from));
  const { renamed, replaced, errors } = moveFiles(ctx, row, items);
  if (renamed + replaced) ctx.db.update(monitored).set({ path: expectedFolder(ctx, row) }).where(eq(monitored.id, row.id)).run();
  return { renamed: renamed + replaced, errors };
}

/** Moves misfiled episodes into their year folders (see seasonFolderFixes) and removes the season folders left empty. */
export function fixSeasonFolders(ctx: AppContext, row: MonitoredRow): { moved: number; duplicates: number; errors: string[] } {
  const { renamed, replaced, errors } = moveFiles(ctx, row, seasonFolderFixes(ctx, row));
  return { moved: renamed, duplicates: replaced, errors };
}

export type DeleteScope = { scope: 'movie' } | { scope: 'show' } | { scope: 'season'; season: number } | { scope: 'episode'; season: number; episode: number };

/**
 * Deletes files for a movie, a whole show, a season or one episode. With unmonitor the app
 * also stops looking for them, otherwise they are searched for again.
 */
export function deleteFiles(ctx: AppContext, row: MonitoredRow, what: DeleteScope, unmonitor: boolean, by?: string): { deleted: number; freed: number } {
  const root = rootFor(ctx, row);
  let deleted = 0;
  let freed = 0;
  const remove = (p: string) => {
    assertInside(root, p);
    if (fs.existsSync(p)) {
      freed += discard(ctx, root, p, { kind: row.kind, tmdbId: row.tmdbId, title: row.title, reason: 'Deleted', by });
      deleted++;
    }
    pruneEmpty(root, path.dirname(p));
  };

  if (row.kind === 'movie') {
    if (what.scope !== 'movie') throw new Error('Movies only have one file');
    if (row.filePath) remove(row.filePath);
    ctx.db.update(monitored).set({ filePath: null, fileQuality: null, ...(unmonitor ? { monitored: false } : {}) }).where(eq(monitored.id, row.id)).run();
    return { deleted, freed };
  }
  if (what.scope === 'movie') throw new Error('Pick a show, season or episode');
  const eps = episodesOf(ctx, row.id).filter((e) => what.scope === 'show' || (e.season === what.season && (what.scope === 'season' || e.episode === what.episode)));
  const paths = new Set(eps.map((e) => e.filePath).filter((p): p is string => Boolean(p)));
  for (const p of paths) remove(p);
  for (const e of episodesOf(ctx, row.id)) {
    // A multi-episode file takes its partner episodes with it.
    // Only the episodes picked are unmonitored; partners are searched for again.
    const picked = eps.some((x) => x.id === e.id);
    if (picked || (e.filePath && paths.has(e.filePath))) {
      ctx.db.update(monitoredEpisodes).set({ filePath: null, fileQuality: null, ...(unmonitor && picked ? { monitored: false } : {}) }).where(eq(monitoredEpisodes.id, e.id)).run();
    }
  }
  if (unmonitor && what.scope === 'show') ctx.db.update(monitored).set({ monitored: false }).where(eq(monitored.id, row.id)).run();
  if (unmonitor && what.scope === 'season' && row.seasons) {
    const seasons = (JSON.parse(row.seasons) as number[]).filter((s) => s !== what.season);
    ctx.db.update(monitored).set({ seasons: JSON.stringify(seasons) }).where(eq(monitored.id, row.id)).run();
  }
  return { deleted, freed };
}

/** Deletes a title's whole folder (extras and subtitles included). Used when removing a title with "delete files". */
export function deleteFolder(ctx: AppContext, row: MonitoredRow, by?: string, reason = 'Removed'): number {
  const root = rootFor(ctx, row);
  const folder = row.path;
  if (!folder || !fs.existsSync(folder)) return 0;
  assertInside(root, folder);
  // Never the media folder itself.
  if (path.resolve(folder) === path.resolve(root)) throw new Error('Refusing to delete the whole media folder');
  return discard(ctx, root, folder, { kind: row.kind, tmdbId: row.tmdbId, title: row.title, reason, by });
}
