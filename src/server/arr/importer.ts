import { and, eq, inArray } from 'drizzle-orm';
import { requestAvailable } from '../notify/events.js';
import { notify } from '../notify/service.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AppContext } from '../context.js';
import { discard } from '../files/recycle.js';
import { downloads, monitored, monitoredEpisodes, requests } from '../db/schema.js';
import { renderName } from './naming.js';
import { normalizeTitle, parseRelease, VIDEO_EXTENSIONS } from './parser.js';
import { insideRoot } from '../lib/paths.js';
import { qualityRank } from './quality.js';
import { listRoots, rootOf } from './roots.js';
import { followMovedFolder, seasonDir, titleFolders } from '../files/service.js';
import { listFormats, scoreRelease } from './formats.js';
import { getProfile } from './profiles.js';
import { afterImport } from '../files/after-import.js';
import { issueFixed } from '../issues/service.js';
import { isYearSeason, seasonNumbering } from './seasons.js';

const SAMPLE_MAX = 80 * 1024 * 1024;

/**
 * The title's folder already in its root when Cinemask hasn't recorded one: "CIA (2025)" from the
 * library when TMDB now dates the show 2026, so new episodes join it instead of starting "CIA (2026)".
 */
function existingFolder(ctx: AppContext, row: typeof monitored.$inferSelect, root: string): string | null {
  return titleFolders(ctx, row).find((f) => insideRoot(root, f.folder))?.folder ?? null;
}

/** Converts a path reported by a download client (its own container) to the path inside this one. */
export function mapRemotePath(ctx: AppContext, remote: string): string {
  const mappings = ctx.settings.get('media').remotePathMappings;
  const norm = remote.replace(/\\/g, '/');
  for (const m of [...mappings].sort((a, b) => b.remote.length - a.remote.length)) {
    const from = m.remote.replace(/\\/g, '/').replace(/\/+$/, '');
    if (norm === from || norm.startsWith(`${from}/`)) return path.join(m.local, norm.slice(from.length));
  }
  return norm;
}

/**
 * Where a finished download is on this side. When the client's path doesn't exist here (its
 * folders are mounted elsewhere and no mapping covers them), the same file or folder name is looked
 * for in the downloads folder (and its category folders), the watch folder and the library folders.
 */
export function locateDownload(ctx: AppContext, remote: string): string {
  const mapped = mapRemotePath(ctx, remote);
  if (fs.existsSync(mapped)) return mapped;
  const name = path.basename(remote.replace(/\\/g, '/'));
  if (!name || name === '.' || name === '..') return mapped;
  const media = ctx.settings.get('media');
  const look = (dir: string | null | undefined, depth: number, filesOnly = false): string | null => {
    if (!dir || !fs.existsSync(dir)) return null;
    const here = path.join(dir, name);
    if (fs.existsSync(here) && !fs.lstatSync(here).isSymbolicLink() && (!filesOnly || fs.statSync(here).isFile())) return here;
    if (depth <= 0) return null;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const found = look(path.join(dir, e.name), depth - 1);
      if (found) return found;
    }
    return null;
  };
  return look(media.downloadsPath, 2) ?? look(media.watchFolder, 0) ?? // In a library folder only a loose file counts: a folder there may be a title's own folder.
    listRoots(ctx).reduce<string | null>((hit, r) => hit ?? look(r.path, 0, true), null) ?? mapped;
}

/** Video files in a download, skipping samples and extras. */
export function findVideos(p: string): string[] {
  if (!fs.existsSync(p)) return [];
  const st = fs.statSync(p);
  if (st.isFile()) return VIDEO_EXTENSIONS.includes(path.extname(p).toLowerCase()) ? [p] : [];
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue; // never follow links out of the download folder
      if (e.isDirectory()) walk(full, depth + 1);
      else if (VIDEO_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) out.push(full);
    }
  };
  walk(p, 0);
  const real = out.filter((f) => !/\bsample\b/i.test(path.basename(f)) || fs.statSync(f).size > SAMPLE_MAX);
  return real.length ? real : out;
}

export const UNPACKED = '_unpacked';

/** Where a download's archives are unpacked (see unpack.ts): a folder inside it, or next to a download that is a single archive. */
export function unpackedDir(p: string): string {
  return fs.existsSync(p) && fs.statSync(p).isFile() ? `${p}${UNPACKED}` : path.join(p, UNPACKED);
}

/** The first volume of a RAR, 7z or zip archive (part2.rar, .r01 and .7z.002 follow on from it). */
const FIRST_VOLUME = /(?:(?<!\.part\d+)\.rar|\.part0*1\.rar|\.7z(?:\.0*1)?|\.zip)$/i;

/** Archives in a download that a client left packed. */
export function findArchives(p: string): string[] {
  if (!fs.existsSync(p)) return [];
  if (fs.statSync(p).isFile()) return FIRST_VOLUME.test(p) ? [p] : [];
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (e.name !== UNPACKED) walk(full, depth + 1);
      } else if (FIRST_VOLUME.test(e.name)) out.push(full);
    }
  };
  walk(p, 0);
  return out;
}

/** A download that is a whole Blu-ray disc (a BDMV folder of .m2ts streams) or a disc image, which can't be imported. */
export class FullDiscError extends Error {}

/** Whether a download is a full disc copy rather than video files: a BDMV folder, .m2ts streams or an .iso image. */
export function isFullDisc(p: string): boolean {
  if (!fs.existsSync(p)) return false;
  const disc = (name: string) => /\.(m2ts|iso)$/i.test(name);
  if (fs.statSync(p).isFile()) return disc(p);
  let found = false;
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || found) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (e.name.toUpperCase() === 'BDMV') found = true;
        else walk(path.join(dir, e.name), depth + 1);
      } else if (disc(e.name)) found = true;
      if (found) return;
    }
  };
  walk(p, 0);
  return found;
}

/**
 * Places a file at dest using the configured import mode. Hardlinks fall back to copying across disks.
 *
 * Async on purpose: a copy between two network shares (downloads on one, library on another) can take
 * minutes per episode, and a synchronous copy holds up every request until it finishes. Copies go to
 * "<dest>.partial" first and are renamed into place, so a media server never picks up half a file.
 */
export async function placeFile(src: string, dest: string, mode: 'hardlink' | 'copy' | 'move') {
  if (path.resolve(src) === path.resolve(dest)) return; // already in place; removing dest would lose it
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.rm(dest, { force: true });
  if (mode === 'move') {
    try {
      await fsp.rename(src, dest);
      return;
    } catch {
      // different filesystem: copy, then remove the original
    }
    await copyInto(src, dest);
    await fsp.rm(src);
    return;
  }
  if (mode === 'hardlink') {
    try {
      await fsp.link(src, dest);
      return;
    } catch {
      // different filesystem: copy instead
    }
  }
  await copyInto(src, dest);
}

async function copyInto(src: string, dest: string) {
  const partial = `${dest}.partial`;
  try {
    await fsp.copyFile(src, partial);
    await fsp.rename(partial, dest);
  } catch (err) {
    await fsp.rm(partial, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Refuses any destination outside the media root, whatever the naming template produced. */
const inside = insideRoot;

export interface ImportResult {
  imported: string[];
  skipped: string[];
  /** Episode files that matched nothing known, put in the review folder to be imported by hand. */
  held: string[];
}

/** The folder, inside the downloads folder, where episodes that couldn't be placed wait for review. */
export const REVIEW_FOLDER = 'Needs review';

/** Where unmatched episode files wait to be imported by hand (Downloads → Import), or null with no usable downloads folder. */
export function reviewDir(ctx: AppContext): string | null {
  const downloadsPath = ctx.settings.get('media').downloadsPath;
  return downloadsPath && fs.existsSync(downloadsPath) ? path.join(downloadsPath, REVIEW_FOLDER) : null;
}

/**
 * Puts a downloaded file that matched no known episode in the review folder, under a folder named
 * after the show so manual import can guess it. Returns where it went, or null when there's nowhere to put it.
 */
async function holdForReview(ctx: AppContext, show: { title: string; year: number | null }, file: string, mode: 'hardlink' | 'copy' | 'move'): Promise<string | null> {
  const dir = reviewDir(ctx);
  if (!dir) return null;
  const name = `${show.title}${show.year ? ` (${show.year})` : ''}`.replace(/[\\/:*?"<>|]/g, '').trim() || 'Unknown show';
  const dest = path.join(dir, name, path.basename(file));
  if (!inside(dir, dest)) return null;
  await placeFile(file, dest, mode);
  return dest;
}

export interface ImportOptions {
  mode?: 'hardlink' | 'copy' | 'move';
  /** The episode(s) a single file is, picked by hand; wins over what the file name says. */
  episode?: { season: number; episodes: number[] };
  /** Imported by hand: replaces the current file even when it looks as good. */
  replace?: boolean;
  /** Episode files that match nothing known go to the review folder instead of failing the download. */
  holdUnmatched?: boolean;
  /**
   * Episodes (monitored_episodes ids) already filled by other files of the same batch. A file that
   * comes to one of them again is left where it is instead of replacing the first.
   */
  claimed?: Set<number>;
}

/** An episode title, as words, when it's specific enough to find in a file name ("Pilot" is; "Episode 5" isn't). */
function titleWords(title: string | null): string[] {
  if (!title) return [];
  return title
    .split(/\s+(?:\/|;|\+)\s+/)
    .map(normalizeTitle)
    .filter((t) => t.length >= 4 && !/^(episode|ep|chapter|part|segment) \d+$/.test(t));
}

/**
 * The episode a file's name says by title, when its number points somewhere else. Releases number
 * some shows differently from TMDB (cartoons with two segments per episode, say), so S03E25 in the
 * file can be another episode on TMDB. When the title after "S03E25" fits exactly one other episode
 * of the show, and not the numbered one, that's the episode. Otherwise null: the number stands.
 */
export function episodeByTitle<E extends { id: number; title: string | null }>(file: string, numbered: E | undefined, all: E[]): E | null {
  const m = /S\d{1,4}E\d{1,4}(?:-?E\d{1,4})*(.+)$/i.exec(path.parse(path.basename(file)).name);
  if (!m) return null;
  const tail = ` ${normalizeTitle(m[1]!)} `;
  const named = (e: E) => titleWords(e.title).some((t) => tail.includes(` ${t} `));
  if (numbered && named(numbered)) return null;
  const hits = all.filter(named);
  return hits.length === 1 && hits[0]!.id !== numbered?.id ? hits[0]! : null;
}

export async function importDownload(ctx: AppContext, downloadId: number, sourcePath: string, opts: ImportOptions = {}): Promise<ImportResult> {
  const mode = opts.mode;
  const dl = ctx.db.select().from(downloads).where(eq(downloads.id, downloadId)).get();
  if (!dl?.monitoredId) throw new Error('This download is not linked to a movie or show');
  // Grabbed by an Upgrade: someone asked for this file to replace the one on disk.
  const replace = opts.replace || dl.replaceFile;
  const stored = ctx.db.select().from(monitored).where(eq(monitored.id, dl.monitoredId)).get();
  if (!stored) throw new Error('The movie or show was removed');
  // Moved to another library since (BingeBandit's Move, say): the upgrade goes where the title is now.
  const row = followMovedFolder(ctx, stored);
  const mediaSettings = ctx.settings.get('media');
  const naming = ctx.settings.get('naming');
  const located = locateDownload(ctx, sourcePath);
  const found = findVideos(located);
  const files = found.length ? found : findVideos(unpackedDir(located));
  if (!files.length) {
    if (findArchives(located).length) {
      throw new Error(
        `${path.basename(located)} is packed in an archive with no video files beside it. Turn on "Unpack archives" in Settings → Media management, or unpacking in the download client, then retry the import.`,
      );
    }
    if (isFullDisc(located)) {
      throw new FullDiscError(
        `${path.basename(located)} is a full Blu-ray disc copy (BDMV/.m2ts files), not video files, so it can't be imported. Delete it from the downloads folder, or convert it to .mkv and import it from Downloads → Import.`,
      );
    }
    const clientDir = path.posix.dirname(sourcePath.replace(/\\/g, '/'));
    throw new Error(
      `No video files found at ${sourcePath}, and nothing by that name in the downloads, watch or library folders. If the download client sees its folders at different paths, add a remote path mapping in Settings → Media management from ${clientDir} to the same folder as Cinemask sees it.`,
    );
  }
  const result: ImportResult = { imported: [], skipped: [], held: [] };
  // Two files of one release that come to the same episode: the first is kept, not replaced by the second.
  const claimed = opts.claimed ?? new Set<number>();
  const heldWhy: string[] = [];
  // The release's custom format score under the title's profile, kept with the file so later
  // releases can be compared with it.
  const profile = getProfile(ctx, row.profileId);
  const scoreOf = (release: string) => {
    if (!profile) return null;
    const parsed = parseRelease(release);
    return scoreRelease(listFormats(ctx), profile.formatScores, { title: release, indexer: dl.indexer ?? '', protocol: dl.protocol === 'direct' ? 'torrent' : dl.protocol, size: dl.size ?? 0 }, parsed).score;
  };
  const releaseScore = scoreOf(dl.title);
  // Same quality, better format score (e.g. now with HDR): still an upgrade when the profile wants one.
  const betterFormat = (curQuality: string, curScore: number | null, quality: string) =>
    qualityRank(curQuality) === qualityRank(quality) && curScore !== null && releaseScore !== null && releaseScore > curScore;

  if (row.kind === 'movie') {
    const root = rootOf(ctx, row).path;
    const file = files.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0]!;
    const quality = dl.quality ?? parseRelease(path.basename(file)).quality;
    const folder = row.path ?? existingFolder(ctx, row, root) ?? path.join(root, renderName(naming.movieFolder, { movieTitle: row.title, year: row.year, tmdbId: row.tmdbId }));
    const name = naming.renameFiles ? renderName(naming.movieFile, { movieTitle: row.title, year: row.year, quality, tmdbId: row.tmdbId }) : path.parse(file).name;
    const dest = path.join(folder, `${name}${path.extname(file).toLowerCase()}`);
    if (!inside(root, dest)) throw new Error('Refusing to write outside the movies folder');
    if (!replace && row.filePath && row.fileQuality && qualityRank(row.fileQuality) >= qualityRank(quality) && !betterFormat(row.fileQuality, row.fileFormatScore, quality)) {
      result.skipped.push(`${path.basename(file)}: existing file is as good or better`);
    } else {
      await placeFile(file, dest, mode ?? mediaSettings.importMode);
      if (row.filePath && row.filePath !== dest && inside(root, row.filePath) && fs.existsSync(row.filePath)) discard(ctx, root, row.filePath, { kind: row.kind, tmdbId: row.tmdbId, title: row.title, reason: 'Replaced by a better copy' });
      ctx.db.update(monitored).set({ path: folder, filePath: dest, fileQuality: quality, fileRelease: dl.title, fileFormatScore: releaseScore, fileInfo: null }).where(eq(monitored.id, row.id)).run();
      result.imported.push(dest);
    }
  } else {
    const root = rootOf(ctx, row).path;
    const seriesFolder = row.path ?? existingFolder(ctx, row, root) ?? path.join(root, renderName(naming.seriesFolder, { seriesTitle: row.title, year: row.year, tmdbId: row.tmdbId }));
    const grabbed = dl.episodes ? (JSON.parse(dl.episodes) as { season: number; episodes: number[] }) : null;
    // Shows TMDB numbers 1, 2, 3… but the library files by year (Looney Tunes): see seasons.ts.
    const numbering = seasonNumbering(ctx, { ...row, path: seriesFolder });
    // A file that matches no episode Cinemask knows of (not synced yet, or misnamed) waits for review instead.
    const unmatched = async (file: string, why: string) => {
      const held = opts.holdUnmatched ? await holdForReview(ctx, row, file, mode ?? mediaSettings.importMode) : null;
      if (held) {
        result.held.push(held);
        heldWhy.push(`${path.basename(file)}: ${why}`);
      } else result.skipped.push(`${path.basename(file)}: ${why}`);
    };
    for (const file of files) {
      const parsed = parseRelease(path.basename(file));
      // A file named by air date ("20.20.2025.10.17") is the episode that aired that day.
      const dated = !opts.episode && parsed.season === null && parsed.airDate
        ? ctx.db.select().from(monitoredEpisodes).where(and(eq(monitoredEpisodes.monitoredId, row.id), eq(monitoredEpisodes.airDate, parsed.airDate))).get()
        : undefined;
      // Anime numbered from the first episode ("Show - 112") is whichever season that falls in.
      const numbered = !opts.episode && !dated && parsed.season === null && parsed.absolute.length
        ? parsed.absolute
            .map((n) => ctx.db.select().from(monitoredEpisodes).where(and(eq(monitoredEpisodes.monitoredId, row.id), eq(monitoredEpisodes.absoluteNumber, n))).get())
            .filter((e): e is NonNullable<typeof e> => Boolean(e))
        : [];
      const bySeason = numbered.filter((e) => e.season === numbered[0]?.season);
      let season = opts.episode?.season ?? dated?.season ?? bySeason[0]?.season ?? parsed.season ?? grabbed?.season ?? null;
      let eps = opts.episode?.episodes ?? (dated ? [dated.episode] : bySeason.length ? bySeason.map((e) => e.episode) : parsed.episodes.length ? parsed.episodes : grabbed?.episodes.length === 1 ? grabbed.episodes : []);
      // Named by year ("S1936E05"): the TMDB episode that year's episode is.
      if (isYearSeason(season) && numbering.map && eps.length) {
        const hits = eps.map((n) => numbering.map!.fromDisk(season!, n)).filter((e): e is NonNullable<typeof e> => Boolean(e));
        if (hits.length === eps.length && hits.every((h) => h.season === hits[0]!.season)) {
          season = hits[0]!.season;
          eps = hits.map((h) => h.episode);
        }
      }
      if (season === null || !eps.length) {
        await unmatched(file, 'could not tell which episode it is');
        continue;
      }
      const numberedSeason: number = season;
      let epRows = eps
        .map((n) => ctx.db.select().from(monitoredEpisodes).where(and(eq(monitoredEpisodes.monitoredId, row.id), eq(monitoredEpisodes.season, numberedSeason), eq(monitoredEpisodes.episode, n))).get())
        .filter((e): e is NonNullable<typeof e> => Boolean(e));
      // One episode by its number, but its title in the name is another episode's: the title wins.
      if (!opts.episode && eps.length === 1 && parsed.season !== null && !isYearSeason(season)) {
        const all = ctx.db.select().from(monitoredEpisodes).where(eq(monitoredEpisodes.monitoredId, row.id)).all().filter((e) => e.season > 0 || numberedSeason === 0);
        const other = episodeByTitle(file, epRows[0], all);
        if (other) {
          season = other.season;
          eps = [other.episode];
          epRows = [other];
        }
      }
      if (epRows.some((e) => claimed.has(e.id))) {
        result.skipped.push(`${path.basename(file)}: another file in this import is already S${season}E${eps.join('E')}`);
        continue;
      }
      if (!epRows.length) {
        await unmatched(file, `S${season}E${eps.join('E')} is not a known episode`);
        continue;
      }
      const quality = parsed.quality !== 'Unknown' ? parsed.quality : (dl.quality ?? 'Unknown');
      if (!replace && epRows.every((e) => e.fileQuality && qualityRank(e.fileQuality) >= qualityRank(quality) && !betterFormat(e.fileQuality, e.fileFormatScore, quality))) {
        result.skipped.push(`${path.basename(file)}: existing file is as good or better`);
        continue;
      }
      // Filed the way the library already is: by year when the show's folders or media server go by year.
      const onDisk = numbering.byYear && numbering.map ? eps.map((n) => numbering.map!.toDisk(season!, n)) : [];
      const disk = onDisk.length && onDisk.every((d) => d && d.season === onDisk[0]!.season) ? { season: onDisk[0]!.season, episodes: onDisk.map((d) => d!.episode) } : { season, episodes: eps };
      const values = { seriesTitle: row.title, year: row.year, season: disk.season, episodes: disk.episodes, episodeTitle: epRows.length === 1 ? epRows[0]!.title : epRows.map((e) => e.title).join(' + '), quality, tmdbId: row.tmdbId };
      // A "Season 1" already there takes "Season 01" files too, so a season stays in one folder.
      const dir = seasonDir(seriesFolder, renderName(naming.seasonFolder, values), disk.season);
      const name = naming.renameFiles ? renderName(naming.episodeFile, values) : path.parse(file).name;
      const dest = path.join(dir, `${name}${path.extname(file).toLowerCase()}`);
      if (!inside(root, dest)) throw new Error('Refusing to write outside the TV folder');
      await placeFile(file, dest, mode ?? mediaSettings.importMode);
      for (const e of epRows) {
        claimed.add(e.id);
        if (e.filePath && e.filePath !== dest && inside(root, e.filePath) && fs.existsSync(e.filePath)) discard(ctx, root, e.filePath, { kind: row.kind, tmdbId: row.tmdbId, title: `${row.title} S${String(e.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')}`, reason: 'Replaced by a better copy' });
        ctx.db.update(monitoredEpisodes).set({ filePath: dest, fileQuality: quality, fileRelease: dl.title, fileFormatScore: releaseScore, fileInfo: null }).where(eq(monitoredEpisodes.id, e.id)).run();
      }
      result.imported.push(dest);
    }
    ctx.db.update(monitored).set({ path: seriesFolder }).where(eq(monitored.id, row.id)).run();
  }

  const review = result.held.length
    ? `${result.held.length === 1 ? '1 file' : `${result.held.length} files`} didn't match a known episode and ${result.held.length === 1 ? 'waits' : 'wait'} in Downloads → Import (${REVIEW_FOLDER}): ${heldWhy.join('; ')}`
    : null;
  if (result.imported.length) {
    ctx.db.update(downloads).set({ status: 'imported', importedAt: Date.now(), outputPath: sourcePath, error: null, ...(review ? { warning: review } : {}) }).where(eq(downloads.id, dl.id)).run();
    // A movie's file answers every approved request for it. A show's upgrade request is done once
    // the last upgrade download for it is in (its other requests wait for the library sync).
    const othersUpgrading = () =>
      ctx.db
        .select()
        .from(downloads)
        .where(and(eq(downloads.monitoredId, row.id), eq(downloads.replaceFile, true), inArray(downloads.status, ['held', 'queued', 'downloading', 'paused', 'completed', 'importing'])))
        .all()
        .some((d) => d.id !== dl.id);
    const done = row.kind === 'movie' ? undefined : dl.replaceFile && !dl.issueId && !othersUpgrading() ? eq(requests.upgrade, true) : null;
    if (done !== null) {
      const which = and(eq(requests.monitoredId, row.id), eq(requests.status, 'approved'), done);
      const open = ctx.db.select().from(requests).where(which).all();
      ctx.db.update(requests).set({ status: 'available' }).where(which).run();
      for (const r of open) requestAvailable(ctx, r);
    }
    if (dl.issueId) issueFixed(ctx, dl.issueId, `Replaced with a different copy (${dl.title}).`);
    // Read what's really in the new files, and fetch subtitles, in the background.
    void afterImport(ctx, row.id);
    notify(ctx, { event: 'download.imported', title: 'Download imported', message: `${row.title}${row.year ? ` (${row.year})` : ''} is ready to watch`, data: { kind: row.kind, tmdbId: row.tmdbId, release: dl.title } });
  } else if (result.held.length) {
    // Nothing went in, but nothing failed either: the files are waiting for someone to say what they are.
    ctx.db.update(downloads).set({ status: 'imported', importedAt: Date.now(), outputPath: sourcePath, error: null, warning: review }).where(eq(downloads.id, dl.id)).run();
    notify(ctx, { event: 'download.imported', title: 'Download needs review', message: `${row.title}: ${review}`, data: { kind: row.kind, tmdbId: row.tmdbId, release: dl.title } });
  } else {
    ctx.db.update(downloads).set({ status: 'failed', error: result.skipped.join('; ') || 'Nothing to import' }).where(eq(downloads.id, dl.id)).run();
  }
  return result;
}
