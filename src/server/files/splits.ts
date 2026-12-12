import { eq } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import type { AppContext } from "../context.js";
import { monitored, type MediaKind } from "../db/schema.js";
import type { MonitoredRow } from "../arr/monitor.js";
import { renderName } from "../arr/naming.js";
import { findVideos } from "../arr/importer.js";
import { listRoots } from "../arr/roots.js";
import {
  assertInside,
  claimedFolders,
  expectedFolder,
  insideRoot,
  scanFolder,
  seasonDir,
  seasonOfFolder,
  titleFolders,
} from "./service.js";

/**
 * One title spread over more than one folder: "CIA (2025)" and "CIA (2026)" (TMDB changed the
 * show's year after the first folder was made), or "Season 01" beside "Season 1" in a show's folder.
 */
export interface FolderSplit {
  monitoredId: number;
  kind: MediaKind;
  tmdbId: number;
  title: string;
  year: number | null;
  /** The folder everything would be merged into. */
  keep: string;
  /** Other folders of the whole title, each with how many videos it holds. */
  folders: { path: string; videos: number }[];
  /** Seasons split across folders inside the kept folder (or inside any of the title's folders). */
  seasons: {
    season: number;
    keep: string;
    others: { path: string; videos: number }[];
  }[];
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const videoCount = (dir: string) => (isDir(dir) ? findVideos(dir).length : 0);

/** The root a path sits in, of the title's kind. */
const rootOfPath = (ctx: AppContext, kind: MediaKind, p: string) =>
  listRoots(ctx, kind).find((r) => insideRoot(r.path, p))?.path ?? null;

/** Season folders in a show's folder that stand for the same season. */
function seasonSplits(
  ctx: AppContext,
  row: MonitoredRow,
  showDir: string,
): FolderSplit["seasons"] {
  if (row.kind !== "show" || !isDir(showDir)) return [];
  const bySeason = new Map<number, string[]>();
  for (const e of fs.readdirSync(showDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const s = seasonOfFolder(e.name);
    if (s !== null) bySeason.set(s, [...(bySeason.get(s) ?? []), e.name]);
  }
  const template = ctx.settings.get("naming").seasonFolder;
  const out: FolderSplit["seasons"] = [];
  for (const [season, names] of [...bySeason].sort(([a], [b]) => a - b)) {
    if (names.length < 2) continue;
    const wanted = renderName(template, {
      seriesTitle: row.title,
      year: row.year,
      season,
      tmdbId: row.tmdbId,
    });
    const counted = names.map((n) => ({
      path: path.join(showDir, n),
      videos: videoCount(path.join(showDir, n)),
    }));
    // The folder the naming setting gives wins; otherwise the one with the most episodes.
    const keep =
      counted.find((c) => path.basename(c.path) === wanted) ??
      [...counted].sort(
        (a, b) => b.videos - a.videos || a.path.localeCompare(b.path),
      )[0]!;
    out.push({
      season,
      keep: keep.path,
      others: counted.filter((c) => c !== keep),
    });
  }
  return out;
}

/** The folder a split title is merged into: its recorded one, else the one the naming gives, else the fullest. */
function keeperOf(row: MonitoredRow, found: { folder: string }[]): string {
  const recorded = row.path && isDir(row.path) ? path.resolve(row.path) : null;
  const hit = found.find((f) => path.resolve(f.folder) === recorded);
  if (hit) return hit.folder;
  // titleFolders lists the expected folder first when it exists; among the rest the fullest wins.
  const counted = found.map((f, i) => ({
    folder: f.folder,
    videos: videoCount(f.folder),
    i,
  }));
  return counted.sort(
    (a, b) =>
      (a.i === 0 && b.i !== 0 ? -1 : 0) || b.videos - a.videos || a.i - b.i,
  )[0]!.folder;
}

function splitOf(
  ctx: AppContext,
  row: MonitoredRow,
  claimed: Set<string>,
): FolderSplit | null {
  const found = titleFolders(ctx, row, true, claimed);
  if (!found.length) return null;
  const keep = keeperOf(row, found);
  const folders = found
    .filter((f) => f.folder !== keep)
    .map((f) => ({ path: f.folder, videos: videoCount(f.folder) }));
  const seasons = [keep, ...folders.map((f) => f.path)].flatMap((d) =>
    seasonSplits(ctx, row, d),
  );
  if (!folders.length && !seasons.length) return null;
  return {
    monitoredId: row.id,
    kind: row.kind,
    tmdbId: row.tmdbId,
    title: row.title,
    year: row.year,
    keep,
    folders,
    seasons,
  };
}

/** Every monitored title in more than one folder, or with a season in more than one folder. Nothing is touched. */
export async function findFolderSplits(ctx: AppContext): Promise<FolderSplit[]> {
  const claimed = claimedFolders(ctx);
  const out: FolderSplit[] = [];
  for (const row of ctx.db.select().from(monitored).all()) {
    // A whole-library pass: one title at a time, letting other requests in between.
    await new Promise<void>((r) => setImmediate(r));
    try {
      const s = splitOf(ctx, row, claimed);
      if (s) out.push(s);
    } catch {
      // An unreadable folder is skipped, not fatal to the report.
    }
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

export interface MergeResult {
  folder: string;
  moved: number;
  /** Files left where they were because a file of that name is already in the kept folder. */
  conflicts: string[];
  /** Folders emptied by the merge and removed. */
  removed: string[];
}

/** Moves a file, copying then removing it when the two folders are on different disks. */
function moveFile(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.unlinkSync(from);
  }
}

/**
 * Merges one title's split folders into the one it keeps: every file moves to the same place in
 * the kept folder, season folders landing in the kept folder's folder for that season. Nothing is
 * deleted: a file whose name is already taken stays where it is and is reported, and only folders
 * left empty are removed. The title then points at the kept folder and its files are linked again.
 */
export function mergeFolderSplit(
  ctx: AppContext,
  row: MonitoredRow,
): MergeResult {
  const split = splitOf(ctx, row, claimedFolders(ctx));
  const result: MergeResult = {
    folder: split?.keep ?? row.path ?? expectedFolder(ctx, row),
    moved: 0,
    conflicts: [],
    removed: [],
  };
  if (!split) return result;
  const keepRoot = rootOfPath(ctx, row.kind, split.keep);
  if (!keepRoot) throw new Error(`${split.keep} is not in a media folder`);
  const template = ctx.settings.get("naming").seasonFolder;

  const mergeDir = (
    from: string,
    fromRoot: string,
    to: string,
    showLevel: boolean,
  ) => {
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const src = path.join(from, e.name);
      if (e.isSymbolicLink()) {
        result.conflicts.push(src); // links are never followed or moved
        continue;
      }
      let dest = path.join(to, e.name);
      if (e.isDirectory()) {
        const season =
          showLevel && row.kind === "show" ? seasonOfFolder(e.name) : null;
        if (season !== null)
          dest = seasonDir(
            to,
            renderName(template, {
              seriesTitle: row.title,
              year: row.year,
              season,
              tmdbId: row.tmdbId,
            }),
            season,
          );
        assertInside(keepRoot, dest);
        mergeDir(src, fromRoot, dest, false);
        continue;
      }
      assertInside(fromRoot, src);
      assertInside(keepRoot, dest);
      if (fs.existsSync(dest)) {
        result.conflicts.push(src);
        continue;
      }
      moveFile(src, dest);
      result.moved++;
    }
    if (insideRoot(fromRoot, from) && !fs.readdirSync(from).length) {
      fs.rmdirSync(from);
      result.removed.push(from);
    }
  };

  for (const f of split.folders) {
    const fromRoot = rootOfPath(ctx, row.kind, f.path);
    if (!fromRoot) continue;
    assertInside(fromRoot, f.path);
    mergeDir(f.path, fromRoot, split.keep, true);
  }
  // Season splits inside the kept folder (including any the merge above brought in).
  for (const s of seasonSplits(ctx, row, split.keep)) {
    for (const o of s.others) {
      assertInside(keepRoot, o.path);
      mergeDir(o.path, keepRoot, s.keep, false);
    }
  }

  const rootId =
    listRoots(ctx, row.kind).find((r) => r.path === keepRoot)?.id ?? "default";
  const updated = ctx.db
    .update(monitored)
    .set({ path: split.keep, rootId: rootId === "default" ? null : rootId })
    .where(eq(monitored.id, row.id))
    .returning()
    .get()!;
  scanFolder(ctx, updated);
  return result;
}
