import { and, eq, inArray } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import type { AppContext } from '../context.js';
import { downloads, monitored, type MediaKind } from '../db/schema.js';
import { insideRoot } from '../lib/paths.js';
import { findVideos, importDownload, REVIEW_FOLDER, reviewDir, type ImportResult } from './importer.js';
import { monitorTitle } from './monitor.js';
import { parseRelease } from './parser.js';
import { defaultProfileId } from './profiles.js';

const MAX_FILES = 500;

/**
 * Folders manual import may read from: episodes held for review, the downloads folder and the watch
 * folder. The review folder sits inside the downloads folder and comes first, so its files are its own.
 */
export function importFolders(ctx: AppContext): { name: string; path: string }[] {
  const m = ctx.settings.get('media');
  const review = reviewDir(ctx);
  return [
    ...(review ? [{ name: REVIEW_FOLDER, path: review }] : []),
    { name: 'Downloads', path: m.downloadsPath },
    ...(m.watchFolder ? [{ name: 'Watch folder', path: m.watchFolder }] : []),
  ].filter((f) => f.path && fs.existsSync(f.path));
}

export interface ImportableFile {
  path: string;
  folder: string;
  name: string;
  size: number;
  modifiedAt: number;
  guess: { kind: MediaKind; title: string; year: number | null; season: number | null; episodes: number[]; quality: string };
  /** Already brought into the library by an earlier import (the download keeps a hardlinked copy). */
  imported: boolean;
  /** A downloaded episode that matched nothing known, waiting in the review folder. */
  review: boolean;
}

/** Video files waiting in the downloads and watch folders, newest first, with what their names suggest. */
export function listImportable(ctx: AppContext): ImportableFile[] {
  const done = ctx.db
    .select({ outputPath: downloads.outputPath })
    .from(downloads)
    .where(inArray(downloads.status, ['imported']))
    .all()
    .map((d) => d.outputPath)
    .filter((p): p is string => Boolean(p));
  const out: ImportableFile[] = [];
  const folders = importFolders(ctx);
  for (const root of folders) {
    const review = root.name === REVIEW_FOLDER;
    for (const file of findVideos(root.path)) {
      if (!insideRoot(root.path, file)) continue;
      // Listed once, under the first folder it's in (the review folder is inside the downloads folder).
      if (folders.find((f) => insideRoot(f.path, file)) !== root) continue;
      const st = fs.statSync(file);
      const rel = path.relative(root.path, file);
      // The release folder's name usually carries the title and year better than the file name. That's
      // the folder the file sits in, not the top one, which may be the client's "completed" or a category.
      const top = rel.split(path.sep).length > 1 ? path.basename(path.dirname(file)) : path.basename(file);
      const fromFile = parseRelease(path.basename(file));
      const fromTop = parseRelease(top);
      const season = fromFile.season ?? fromTop.season;
      out.push({
        path: file,
        folder: root.name,
        name: rel,
        size: st.size,
        modifiedAt: st.mtimeMs,
        guess: {
          kind: review || season !== null ? 'show' : 'movie',
          title: fromTop.title || fromFile.title,
          year: fromTop.year ?? fromFile.year,
          season,
          episodes: fromFile.episodes.length ? fromFile.episodes : fromTop.episodes,
          quality: fromFile.quality !== 'Unknown' ? fromFile.quality : fromTop.quality,
        },
        imported: !review && done.some((p) => file === p || file.startsWith(`${p.replace(/\/+$/, '')}${path.sep}`)),
        review,
      });
    }
  }
  return out.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, MAX_FILES);
}

/** Imports one file as the movie or episode picked by hand, monitoring the title if it isn't yet. */
export type ManualImportResult = ImportResult & { monitoredId: number };

export async function manualImport(
  ctx: AppContext,
  input: ManualImportInput,
): Promise<ManualImportResult> {
  return (await startManualImport(ctx, input)).done;
}

type ManualImportInput = { path: string; kind: MediaKind; tmdbId: number; season?: number; episodes?: number[]; mode?: 'hardlink' | 'copy' | 'move'; userId: number };

/** How each manual import ended, kept for a while so the page can show the result of one that outlasted its request. */
const finished = new Map<number, { result: ManualImportResult | null; error: string | null; at: number }>();
const FINISHED_KEEP_MS = 60 * 60 * 1000;

/** A manual import that is still copying, or how it ended (null once forgotten, or for another download). */
export function manualImportStatus(id: number): { running: boolean; result: ManualImportResult | null; error: string | null } | null {
  if (running.has(id)) return { running: true, result: null, error: null };
  const f = finished.get(id);
  return f ? { running: false, result: f.result, error: f.error } : null;
}
const running = new Set<number>();

/**
 * Checks the file and the title and records the download, then starts the copy: `done` settles when the
 * file is in the library. A copy to another disk can take minutes, longer than a reverse proxy waits.
 */
export async function startManualImport(
  ctx: AppContext,
  input: ManualImportInput,
): Promise<{ id: number; done: Promise<ManualImportResult> }> {
  const from = importFolders(ctx).find((f) => insideRoot(f.path, input.path));
  if (!from) throw new Error('Only files in the downloads or watch folder can be imported');
  if (!findVideos(input.path).includes(input.path)) throw new Error('That file is gone or is not a video');
  if (input.kind === 'show' && (input.season === undefined || !input.episodes?.length)) throw new Error('Pick the season and episode');
  const existing = ctx.db.select().from(monitored).where(and(eq(monitored.kind, input.kind), eq(monitored.tmdbId, input.tmdbId))).get();
  const row = existing ?? (await monitorTitle(ctx, { kind: input.kind, tmdbId: input.tmdbId, profileId: defaultProfileId(ctx, input.kind), addedBy: input.userId }));
  const episode = input.kind === 'show' ? { season: input.season!, episodes: input.episodes! } : undefined;
  const dl = ctx.db
    .insert(downloads)
    .values({
      monitoredId: row.id,
      episodes: episode ? JSON.stringify(episode) : null,
      title: path.basename(input.path),
      protocol: 'direct',
      indexer: 'Manual import',
      status: 'importing',
      progress: 1,
      size: fs.statSync(input.path).size,
      addedBy: input.userId,
      addedAt: Date.now(),
      completedAt: Date.now(),
    })
    .returning()
    .get();
  const run = async (): Promise<ManualImportResult> => {
    let result: ImportResult;
    try {
      // A held file is Cinemask's own copy, so it moves into the library rather than staying behind.
      const mode = input.mode ?? (from.name === REVIEW_FOLDER ? 'move' : undefined);
      result = await importDownload(ctx, dl.id, input.path, { mode, episode, replace: true });
    } catch (err) {
      ctx.db.update(downloads).set({ status: 'failed', error: (err as Error).message }).where(eq(downloads.id, dl.id)).run();
      throw err;
    }
    if (!result.imported.length) throw new Error(result.skipped.join('; ') || 'Nothing was imported');
    if (from.name === REVIEW_FOLDER) removeEmptyShowFolder(from.path, input.path);
    return { ...result, monitoredId: row.id };
  };
  running.add(dl.id);
  const done = run();
  const settle = (result: ManualImportResult | null, error: string | null) => {
    running.delete(dl.id);
    const now = Date.now();
    for (const [id, f] of finished) if (now - f.at > FINISHED_KEEP_MS) finished.delete(id);
    finished.set(dl.id, { result, error, at: now });
  };
  done.then(
    (r) => settle(r, null),
    (err: unknown) => settle(null, (err as Error).message),
  );
  return { id: dl.id, done };
}

/** Drops a show's folder in the review folder once nothing is left in it to review. */
function removeEmptyShowFolder(review: string, file: string) {
  const top = path.join(review, path.relative(review, file).split(path.sep)[0]!);
  if (top !== file && insideRoot(review, top) && fs.existsSync(top) && !findVideos(top).length) fs.rmSync(top, { recursive: true, force: true });
}

/** Deletes a file from the downloads or watch folder (and its folder, once no videos are left in it). */
export function deleteImportable(ctx: AppContext, file: string): { freed: number } {
  const root = importFolders(ctx).find((f) => insideRoot(f.path, file));
  if (!root) throw new Error('Only files in the downloads or watch folder can be deleted here');
  if (!findVideos(file).includes(file)) throw new Error('That file is gone or is not a video');
  const freed = fs.statSync(file).size;
  fs.rmSync(file);
  // Leftovers (samples, .nfo, artwork) go with the release folder once its last video is gone.
  const top = path.join(root.path, path.relative(root.path, file).split(path.sep)[0]!);
  if (top !== file && insideRoot(root.path, top) && fs.existsSync(top) && !findVideos(top).length) fs.rmSync(top, { recursive: true, force: true });
  return { freed };
}
