import { and, eq, gte } from "drizzle-orm";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { AppContext } from "../context.js";
import { downloads, monitored, type MediaKind } from "../db/schema.js";
import { insideRoot } from "../lib/paths.js";
import {
  findArchives,
  findVideos,
  importDownload,
  REVIEW_FOLDER,
  UNPACKED,
} from "./importer.js";
import { parseRelease, titlesMatch } from "./parser.js";
import { refreshMediaServers } from "./tracker.js";
import { listRoots } from "./roots.js";

/** A release is left alone until nothing in it has changed for this long, so half-written files aren't touched. */
const SETTLE_MS = 10 * 60 * 1000;
/** An empty release folder is only removed once it has been untouched this long (a new torrent starts empty). */
const EMPTY_SETTLE_MS = 60 * 60 * 1000;
/** Folders in the downloads folder that belong to Cinemask itself, never to a release. */
const OWN_FOLDERS = new Set([REVIEW_FOLDER.toLowerCase(), "direct"]);
/** Files a release keeps beside its videos. A folder holding only these (and no video or archive) is done with. */
const LEFTOVER = new Set([
  ".nfo",
  ".txt",
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".webp",
  ".sfv",
  ".srr",
  ".md5",
  ".sha1",
  ".url",
  ".nzb",
  ".torrent",
  ".db",
  ".ini",
  ".srt",
  ".sub",
  ".idx",
  ".ass",
  ".ssa",
  ".vtt",
  ".xml",
  ".log",
  ".par2",
  ".ds_store",
]);
const ACTIVE = [
  "queued",
  "downloading",
  "paused",
  "completed",
  "importing",
  "held",
] as const;
const SOURCE = "Downloads folder";

/** Releases that couldn't be imported, by path and last change, so they aren't retried until something changes. */
const failed = new Map<string, number>();

/** For tests: what a restart does to the memory above. */
export function forgetSweepFailures() {
  failed.clear();
}

const clientName = (p: string | null | undefined) =>
  p ? path.basename(p.replace(/\\/g, "/").replace(/\/+$/, "")) : "";

/** Looks like a release ("Show.S01E02.1080p.WEB-DL-GRP"), as opposed to a category folder such as "tv" or "completed". */
function releaseLike(name: string): boolean {
  const p = parseRelease(name);
  return (
    p.season !== null ||
    p.airDate !== null ||
    p.absolute.length > 0 ||
    p.resolution !== null ||
    p.quality !== "Unknown"
  );
}

/**
 * Release files and folders in the downloads folder. Download clients often file finished downloads
 * by category ("tv", "completed", "kids-tv"), so a folder that isn't itself a release is looked into once.
 */
async function candidates(
  downloadsPath: string,
  skip: string[],
): Promise<string[]> {
  const out: string[] = [];
  const usable = (dir: string, e: fs.Dirent) =>
    !e.isSymbolicLink() &&
    !e.name.startsWith(".") &&
    !e.name.endsWith(UNPACKED) &&
    !OWN_FOLDERS.has(e.name.toLowerCase()) &&
    !skip.some((s) => path.resolve(s) === path.resolve(dir, e.name));
  for (const e of await fsp.readdir(downloadsPath, { withFileTypes: true })) {
    if (!usable(downloadsPath, e)) continue;
    const full = path.join(downloadsPath, e.name);
    if (e.isFile() || releaseLike(e.name)) {
      out.push(full);
      continue;
    }
    if (!e.isDirectory()) continue;
    for (const c of await fsp.readdir(full, { withFileTypes: true }))
      if (usable(full, c) && (c.isFile() || c.isDirectory()))
        out.push(path.join(full, c.name));
  }
  return out;
}

function lastChange(p: string): number {
  let latest = 0;
  for (const f of findVideos(p))
    latest = Math.max(latest, fs.statSync(f).mtimeMs);
  return latest;
}

/** Every file under a folder, symlinks skipped. */
function allFiles(dir: string, depth = 0): string[] {
  if (depth > 4) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...allFiles(full, depth + 1));
    else out.push(full);
  }
  return out;
}

/**
 * Removes a release folder in the downloads folder once nothing in it is worth keeping: no video,
 * no archive, only leftovers like .nfo files, artwork and subtitles (or nothing at all). Never the
 * downloads folder itself or a category folder in it. Says whether it removed anything.
 */
export function removeLeftovers(
  ctx: AppContext,
  dir: string,
  settleMs = 0,
): boolean {
  const downloadsPath = ctx.settings.get("media").downloadsPath;
  if (!downloadsPath || !insideRoot(downloadsPath, dir) || !fs.existsSync(dir))
    return false;
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) return false;
  const rel = path.relative(downloadsPath, dir).split(path.sep);
  // A category folder ("tv") holds releases; only releases themselves go.
  if (rel.length === 1 && !releaseLike(rel[0]!)) return false;
  if (rel.length > 2 || OWN_FOLDERS.has(rel[0]!.toLowerCase())) return false;
  if (findVideos(dir).length || findArchives(dir).length) return false;
  const files = allFiles(dir);
  if (
    files.some(
      (f) =>
        !LEFTOVER.has(path.extname(f).toLowerCase()) &&
        path.basename(f).toLowerCase() !== ".ds_store",
    )
  )
    return false;
  if (settleMs) {
    const newest = Math.max(
      st.mtimeMs,
      ...files.map((f) => fs.statSync(f).mtimeMs),
    );
    if (Date.now() - newest < settleMs) return false;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

/**
 * Deletes what is left of a usenet download in the downloads folder once it has been imported: the
 * archives it was unpacked from, the episodes of a season pack the library already had, the .nfo
 * files. The library has its own copy of everything it took (a hardlink, copy or move), and a usenet
 * download, unlike a torrent, has nothing to seed. Only a release (or a file) in the downloads folder
 * or one of its category folders, never a category folder, Cinemask's own folders or a library
 * folder. With settleMs, only once nothing in it has changed for that long. Says whether it removed anything.
 */
export function removeImportedRelease(
  ctx: AppContext,
  location: string,
  settleMs = 0,
): boolean {
  const media = ctx.settings.get("media");
  const downloadsPath = media.downloadsPath;
  if (!media.cleanUpImported || !downloadsPath) return false;
  if (!insideRoot(downloadsPath, location) || !fs.existsSync(location))
    return false;
  const st = fs.lstatSync(location);
  if (st.isSymbolicLink()) return false;
  const rel = path.relative(downloadsPath, location).split(path.sep);
  if (rel.length > 2 || OWN_FOLDERS.has(rel[0]!.toLowerCase())) return false;
  // A category folder ("Kids TV") holds other releases; only releases themselves go.
  if (st.isDirectory() && rel.length === 1 && !releaseLike(rel[0]!))
    return false;
  if (rel.some((part) => part.endsWith(UNPACKED))) return false;
  if (listRoots(ctx).some((r) => r.path && (insideRoot(r.path, location) || insideRoot(location, r.path))))
    return false;
  if (media.watchFolder && (insideRoot(media.watchFolder, location) || insideRoot(location, media.watchFolder)))
    return false;
  if (settleMs) {
    const files = st.isDirectory() ? allFiles(location) : [location];
    const newest = Math.max(st.mtimeMs, ...files.map((f) => fs.statSync(f).mtimeMs));
    if (Date.now() - newest < settleMs) return false;
  }
  fs.rmSync(location, { recursive: true, force: true });
  // Unpacked beside a download that is a single archive.
  if (st.isFile()) fs.rmSync(`${location}${UNPACKED}`, { recursive: true, force: true });
  return true;
}

/** Of the monitored titles given, the one a release's title and year are; null when none or more than one fits. */
export function findMonitored<R extends { kind: MediaKind; title: string; year: number | null }>(rows: R[], kind: MediaKind, title: string, year: number | null): R | null {
  let hits = rows.filter(
    (r) =>
      r.kind === kind &&
      (titlesMatch(title, r.title) ||
        (year !== null && titlesMatch(`${title} ${year}`, r.title))),
  );
  // A movie's year has to fit; a show's year in a release name ("Wild.Kratts.2018") is often not when it started.
  if (kind === "movie" && year !== null)
    hits = hits.filter((r) => r.year === null || Math.abs(r.year - year) <= 1);
  if (hits.length > 1 && year !== null) {
    const same = hits.filter((r) => r.year === year);
    if (same.length) hits = same;
  }
  return hits.length === 1 ? hits[0]! : null;
}

/** The monitored movie or show a release is, by its name; null when none or more than one fits. */
function matchMonitored(ctx: AppContext, name: string, videos: string[]) {
  const parsed = parseRelease(name);
  const fromFile = parseRelease(path.basename(videos[0]!));
  const title = parsed.title || fromFile.title;
  if (!title) return null;
  const isShow =
    parsed.season !== null ||
    parsed.airDate !== null ||
    parsed.absolute.length > 0 ||
    videos.some((v) => parseRelease(path.basename(v)).season !== null);
  const kind: MediaKind = isShow ? "show" : "movie";
  const year = parsed.year ?? fromFile.year;
  const rows = ctx.db
    .select()
    .from(monitored)
    .where(eq(monitored.kind, kind))
    .all();
  const hit = findMonitored(rows, kind, title, year);
  if (!hit) return null;
  const episodes =
    isShow && parsed.season !== null && parsed.episodes.length
      ? { season: parsed.season, episodes: parsed.episodes }
      : null;
  return { row: hit, episodes };
}

export interface SweepResult {
  imported: number;
  held: number;
  cleaned: number;
}

/**
 * Imports finished downloads left in the downloads folder: ones whose import failed (the client's path
 * didn't match, it dropped the download, Cinemask restarted mid-import) and ones grabbed outside
 * Cinemask for a title it monitors. Each is matched to its earlier download, or else to a monitored
 * movie or show by name. Nothing is added to the library that isn't already monitored; anything left
 * over stays for Downloads → Import. Release folders with nothing but leftovers in them are removed.
 */
export function sweepDownloads(
  ctx: AppContext,
  opts: { now?: boolean } = {},
): Promise<SweepResult> {
  // One sweep at a time: Import now while the scheduled one runs waits for that one instead of racing it.
  if (!running) {
    const startedAt = Date.now();
    status = { ...status, running: true, startedAt };
    running = sweep(ctx, opts).then(
      (result) => {
        status = { running: false, startedAt, finishedAt: Date.now(), result, error: null };
        return result;
      },
      (err: unknown) => {
        status = { running: false, startedAt, finishedAt: Date.now(), result: null, error: (err as Error).message };
        throw err;
      },
    ).finally(() => {
      running = null;
    });
  }
  return running;
}

let running: Promise<SweepResult> | null = null;

/** How long Import all matches (and a single import) waits before answering that it carries on in the background; tests set 0 to answer at once. */
export const SWEEP_WAIT = { ms: 15_000 };

export interface SweepStatus {
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  /** The last finished sweep's counts (scheduled or by hand), or null if it failed or none has run. */
  result: SweepResult | null;
  error: string | null;
}

let status: SweepStatus = { running: false, startedAt: null, finishedAt: null, result: null, error: null };

/** Whether a sweep is running now, and how the last one went: Downloads → Import shows it while a long one copies. */
export function sweepStatus(): SweepStatus {
  return { ...status };
}

/** Lets requests in between releases, so a long backlog never holds the server up. */
const breather = () => new Promise<void>((r) => setImmediate(r));

async function sweep(
  ctx: AppContext,
  opts: { now?: boolean },
): Promise<SweepResult> {
  const result: SweepResult = { imported: 0, held: 0, cleaned: 0 };
  const media = ctx.settings.get("media");
  const downloadsPath = media.downloadsPath;
  if (
    (!media.sweepDownloads && !opts.now) ||
    !downloadsPath ||
    !fs.existsSync(downloadsPath)
  )
    return result;
  // A downloads folder that is (or holds, or sits in) a library folder would import the library into itself.
  const overlaps = (a: string, b: string) =>
    path.resolve(a) === path.resolve(b) || insideRoot(a, b) || insideRoot(b, a);
  if (listRoots(ctx).some((r) => r.path && overlaps(downloadsPath, r.path)))
    return result;
  if (
    media.watchFolder &&
    path.resolve(media.watchFolder) === path.resolve(downloadsPath)
  )
    return result;

  const rows = ctx.db
    .select({
      id: downloads.id,
      title: downloads.title,
      status: downloads.status,
      outputPath: downloads.outputPath,
      monitoredId: downloads.monitoredId,
      protocol: downloads.protocol,
      addedAt: downloads.addedAt,
      completedAt: downloads.completedAt,
    })
    .from(downloads)
    .all();
  // Still with the download client (the tracker imports those) or already imported (a hardlinked copy stays behind).
  const busy = new Set<string>();
  const done = new Set<string>();
  for (const r of rows) {
    const names = [r.title, clientName(r.outputPath)].filter(Boolean);
    if ((ACTIVE as readonly string[]).includes(r.status))
      for (const n of names) busy.add(n);
    if (r.status === "imported") for (const n of names) done.add(n);
  }
  // Imported usenet downloads: whatever is left of them (archives, episodes the library had) can go.
  const spent = new Set<string>();
  for (const r of rows)
    if (r.status === "imported" && r.protocol === "usenet")
      for (const n of [r.title, clientName(r.outputPath)].filter(Boolean)) if (!busy.has(n)) spent.add(n);

  let imported = false;
  for (const full of await candidates(
    downloadsPath,
    [media.watchFolder].filter(Boolean),
  )) {
    await breather();
    if (!insideRoot(downloadsPath, full)) continue;
    const name = path.basename(full);
    if (busy.has(name)) continue;
    if (spent.has(name)) {
      if (removeImportedRelease(ctx, full, EMPTY_SETTLE_MS)) result.cleaned++;
      continue;
    }
    const videos = findVideos(full);
    if (!videos.length) {
      if (removeLeftovers(ctx, full, opts.now ? SETTLE_MS : EMPTY_SETTLE_MS))
        result.cleaned++;
      continue;
    }
    if (done.has(name)) continue;
    const changed = lastChange(full);
    // Asked for by hand: try again what failed before, but still leave files that are being written.
    if (
      Date.now() - changed < (opts.now ? 60_000 : SETTLE_MS) ||
      (!opts.now && failed.get(full) === changed)
    )
      continue;

    // Its own download, when Cinemask grabbed it, the client finished it and the import didn't happen.
    // (One that failed before finishing, stalled say, may have left half a file behind.)
    const own = rows
      .filter(
        (r) =>
          r.monitoredId &&
          r.status === "failed" &&
          r.completedAt !== null &&
          (r.title === name || clientName(r.outputPath) === name),
      )
      .sort((a, b) => b.addedAt - a.addedAt)[0];
    let id = own?.id;
    if (!id) {
      // Swept before and failed, and unchanged since (the memory above is lost on restart): don't add the same failure again.
      const before = ctx.db
        .select({ id: downloads.id })
        .from(downloads)
        .where(
          and(
            eq(downloads.indexer, SOURCE),
            eq(downloads.title, name),
            eq(downloads.status, "failed"),
            gte(downloads.addedAt, Math.floor(changed)),
          ),
        )
        .get();
      if (before && !opts.now) {
        failed.set(full, changed);
        continue;
      }
      if (before) id = before.id;
    }
    if (!id) {
      const match = matchMonitored(ctx, name, videos);
      if (!match) {
        // Not something Cinemask monitors: it waits in Downloads → Import.
        failed.set(full, changed);
        continue;
      }
      id = ctx.db
        .insert(downloads)
        .values({
          monitoredId: match.row.id,
          episodes: match.episodes ? JSON.stringify(match.episodes) : null,
          title: name,
          protocol: "direct",
          indexer: SOURCE,
          status: "importing",
          progress: 1,
          size: videos.reduce((n, v) => n + fs.statSync(v).size, 0),
          addedAt: Date.now(),
          completedAt: Date.now(),
        })
        .returning({ id: downloads.id })
        .get().id;
    } else {
      ctx.db
        .update(downloads)
        .set({ status: "importing", error: null })
        .where(eq(downloads.id, id))
        .run();
    }
    try {
      const r = await importDownload(ctx, id, full, { holdUnmatched: true });
      result.imported += r.imported.length;
      result.held += r.held.length;
      if (r.imported.length) imported = true;
      if (r.imported.length || r.held.length) {
        if (removeLeftovers(ctx, full)) result.cleaned++;
        if (fs.existsSync(full)) failed.set(full, lastChange(full));
        else failed.delete(full);
      } else failed.set(full, changed);
    } catch (err) {
      failed.set(full, changed);
      ctx.db
        .update(downloads)
        .set({ status: "failed", error: (err as Error).message })
        .where(eq(downloads.id, id))
        .run();
    }
  }
  if (imported) await refreshMediaServers(ctx);
  return result;
}
