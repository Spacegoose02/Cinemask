import { and, asc, eq, inArray } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { blocklist, downloadClients, downloads, indexers, monitored, monitoredEpisodes, type DownloadClientType } from '../db/schema.js';
import { media } from '../db/schema.js';
import { bestDecision, byPreference, decide, type DecideOptions, type Decision, type Target } from './decision.js';
import { createClient } from './clients.js';
import { CATEGORIES, searchIndexer, type IndexerConfig, type Release, type SearchQuery } from './indexers.js';
import { upgradeTarget, wantedTarget, type MonitoredRow, type SearchFilter } from './monitor.js';
import { getProfile, searchProfile, type Profile } from './profiles.js';
import { parseRelease, titlesMatch } from './parser.js';
import { openSecret, sealSecret } from './secrets.js';
import { rootOf } from './roots.js';
import { listFormats } from './formats.js';
import { notify } from '../notify/service.js';
import { adaptLowerQuality, adaptSizeLimit, recordOutcome } from '../notices/outcomes.js';

export function enabledIndexers(ctx: AppContext): IndexerConfig[] {
  return ctx.db
    .select()
    .from(indexers)
    .where(eq(indexers.enabled, true))
    .orderBy(asc(indexers.priority))
    .all()
    .map((i) => ({ id: i.id, name: i.name, type: i.type, url: i.url, apiKey: openSecret(ctx, i.apiKey), categories: JSON.parse(i.categories) as number[] }));
}

/** Searches every enabled indexer in parallel. One failing indexer doesn't stop the others. */
export async function searchAll(ctx: AppContext, query: SearchQuery): Promise<{ releases: Release[]; errors: string[] }> {
  const results = await Promise.allSettled(enabledIndexers(ctx).map((i) => searchIndexer(i, query)));
  const releases: Release[] = [];
  const errors: string[] = [];
  for (const r of results) {
    if (r.status === 'fulfilled') releases.push(...r.value);
    else errors.push((r.reason as Error).message);
  }
  // The same release often comes from several indexers; keep the first (highest priority).
  const seen = new Set<string>();
  return { releases: releases.filter((r) => (seen.has(r.title) ? false : (seen.add(r.title), true))), errors };
}

function blocked(ctx: AppContext, monitoredId: number): Set<string> {
  return new Set(ctx.db.select({ t: blocklist.releaseTitle }).from(blocklist).where(eq(blocklist.monitoredId, monitoredId)).all().map((r) => r.t));
}

/** Releases already sent to a client for this title, so the same thing isn't grabbed twice. */
function activeDownloads(ctx: AppContext, monitoredId: number) {
  return ctx.db
    .select()
    .from(downloads)
    .where(and(eq(downloads.monitoredId, monitoredId), inArray(downloads.status, ['held', 'queued', 'downloading', 'paused', 'completed', 'importing'])))
    .all();
}

/** A title as indexers search it: "20/20" finds nothing, "20 20" finds "20.20.2025.10.17". */
const queryText = (title: string) => title.replace(/[/\\:]+/g, ' ').replace(/\s+/g, ' ').trim();

function queriesFor(ctx: AppContext, row: MonitoredRow, target: Target): SearchQuery[] {
  const m = ctx.db.select().from(media).where(and(eq(media.kind, row.kind), eq(media.tmdbId, row.tmdbId))).get();
  if (row.kind === 'movie') {
    return [
      { type: 'movie', imdbId: m?.imdbId, tmdbId: row.tmdbId, categories: CATEGORIES.movies },
      { type: 'search', q: `${row.title} ${row.year ?? ''}`.trim(), categories: CATEGORIES.movies },
    ];
  }
  // Shows filed by year (Looney Tunes) are asked for by year: S1936E05, as indexers and TheTVDB number them.
  const asked = (target.episodes ?? []).map((e) => (e.disk ? { ...e, season: e.disk.season, episode: e.disk.episode } : e));
  const seasons = [...new Set(asked.map((e) => e.season))];
  // Anime is filed by absolute number ("Show - 112"), which a season search doesn't find.
  const anime: SearchQuery[] =
    row.seriesType === 'anime'
      ? (target.episodes ?? [])
          .filter((e) => e.absolute)
          .slice(0, 4)
          .map((e) => ({ type: 'search' as const, q: `${queryText(row.title)} ${String(e.absolute).padStart(2, '0')}`, categories: [...CATEGORIES.tv, ...CATEGORIES.anime] }))
      : [];
  return [...anime, ...seasons.flatMap((season) => {
    const eps = asked.filter((e) => e.season === season);
    const base = { type: 'tvsearch' as const, q: queryText(row.title), tvdbId: m?.tvdbId, categories: CATEGORIES.tv };
    // Ask for single episodes when only a few are missing; otherwise ask for the season (catches packs too).
    return eps.length <= 2 ? eps.map((e) => ({ ...base, season, episode: e.episode })) : [{ ...base, season }];
  })];
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** The show's usual episode length in minutes, from TMDB, or null when unknown. */
function episodeMinutes(ctx: AppContext, tmdbId: number): number | null {
  return ctx.db.select({ r: media.runtime }).from(media).where(and(eq(media.kind, 'show'), eq(media.tmdbId, tmdbId))).get()?.r ?? null;
}

/**
 * Largest wanted release for a title in bytes (per movie or per episode), or null for no limit.
 * The title's own limit wins; otherwise the default, doubled when the title allows larger files.
 */
export function maxSizeFor(ctx: AppContext, row: Pick<MonitoredRow, 'kind' | 'maxSizeMb' | 'tmdbId'> & { largerFiles?: boolean }): number | null {
  if (row.maxSizeMb !== null && row.maxSizeMb !== undefined) return row.maxSizeMb ? row.maxSizeMb * MB : null;
  const limit = defaultMaxSize(ctx, row);
  return limit && row.largerFiles ? limit * 2 : limit;
}

/** The default limit for a title: for episodes, the runtime table; then the flat setting. */
export function defaultMaxSize(ctx: AppContext, row: Pick<MonitoredRow, 'kind' | 'tmdbId'>): number | null {
  const s = ctx.settings.get('downloading');
  if (row.kind === 'show' && s.episodeSizeByRuntime.length) {
    const minutes = episodeMinutes(ctx, row.tmdbId);
    if (minutes) {
      const tiers = [...s.episodeSizeByRuntime].sort((a, b) => a.minutes - b.minutes);
      return (tiers.find((t) => minutes <= t.minutes) ?? tiers[tiers.length - 1]!).gb * GB;
    }
  }
  const gb = row.kind === 'movie' ? s.maxMovieSizeGb : s.maxEpisodeSizeGb;
  return gb ? gb * GB : null;
}

/** How releases are judged for a title, from settings and the title's own size limit. */
export function decideOptions(ctx: AppContext, row: Pick<MonitoredRow, 'kind' | 'maxSizeMb' | 'tmdbId' | 'largerFiles'> & { lowerQualityAt?: number | null }): DecideOptions {
  const s = ctx.settings.get('downloading');
  return {
    skipCam: s.skipCamReleases,
    maxSize: maxSizeFor(ctx, row),
    delay: { usenet: s.usenetDelayMinutes, torrent: s.torrentDelayMinutes, bypassAtCutoff: s.bypassDelayAtCutoff },
    preferredProtocol: s.preferredProtocol,
    formats: listFormats(ctx),
    acceptLower: Boolean(row.lowerQualityAt),
  };
}

const delayedSearches = new Map<number, NodeJS.Timeout>();

/**
 * When the best releases are only being held back by the delay profile, searches the title again
 * once the delay is over (a missed one is picked up by the regular missing search after a restart).
 */
export function retryAfterDelay(ctx: AppContext, row: MonitoredRow, decisions: Decision[]) {
  if (decisions.some((d) => d.accepted)) return;
  const at = Math.min(...decisions.map((d) => d.delayedUntil ?? Infinity));
  if (!Number.isFinite(at)) return;
  clearTimeout(delayedSearches.get(row.id));
  const timer = setTimeout(
    () => {
      delayedSearches.delete(row.id);
      const fresh = ctx.db.select().from(monitored).where(eq(monitored.id, row.id)).get();
      if (fresh?.monitored) void autoSearch(ctx, fresh).catch(() => undefined);
    },
    Math.max(1000, at - Date.now() + 5000),
  );
  timer.unref();
  delayedSearches.set(row.id, timer);
}

const gb = (n: number) => `${(n / GB).toFixed(n < 10 * GB ? 1 : 0)} GB`;

/** The warning kept on a download (and sent to the webhook) when nothing within the size limit was found. */
function oversizeWarning(ctx: AppContext, row: MonitoredRow, d: Decision): string {
  const per = row.kind === 'show' ? ' per episode' : '';
  return `Bigger than the ${gb(maxSizeFor(ctx, row)!)} limit: ${gb(d.oversize!)}${per}. Nothing smaller was found.`;
}

export interface SearchResult {
  decisions: Decision[];
  errors: string[];
}

const recentReleases = new Map<string, { release: Release; covers: Decision['covers']; at: number }>();

/**
 * Releases shown in a title's manual search, so a grab can only use something the indexers actually
 * returned for that same title, along with the episodes it was judged to cover.
 */
export function rememberedRelease(monitoredId: number, guid: string): { release: Release; covers: Decision['covers'] } | null {
  const hit = recentReleases.get(`${monitoredId}:${guid}`);
  return hit && Date.now() - hit.at < 60 * 60 * 1000 ? hit : null;
}

export const MANUAL_TYPES = { any: [] as number[], movies: CATEGORIES.movies, tv: CATEGORIES.tv, audiobooks: CATEGORIES.audiobooks, books: CATEGORIES.books };

/** A free-text search of every indexer, not tied to a title. Results can be grabbed for an hour. */
export async function manualSearch(ctx: AppContext, q: string, type: keyof typeof MANUAL_TYPES): Promise<{ releases: (Release & { quality: string })[]; errors: string[] }> {
  const { releases, errors } = await searchAll(ctx, { type: 'search', q, categories: MANUAL_TYPES[type] });
  for (const r of releases) recentReleases.set(`manual:${r.guid}`, { release: r, covers: null, at: Date.now() });
  if (recentReleases.size > 5000) for (const k of [...recentReleases.keys()].slice(0, 1000)) recentReleases.delete(k);
  return {
    // Releases of exactly what was typed come first, so "48 hours" lists 48 Hours before Travel Man: 48 Hours in….
    releases: releases
      .map((r) => {
        const parsed = parseRelease(r.title);
        return { ...r, quality: parsed.quality, exact: titlesMatch(parsed.title, q) };
      })
      .sort((a, b) => Number(b.exact) - Number(a.exact) || (b.seeders ?? -1) - (a.seeders ?? -1) || (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
      .map(({ exact: _exact, ...r }) => r),
    errors: [...new Set(errors)],
  };
}

/** A release from a manual search, so a grab can only send what the indexers actually returned. */
export function rememberedManual(guid: string): Release | null {
  const hit = recentReleases.get(`manual:${guid}`);
  return hit && Date.now() - hit.at < 60 * 60 * 1000 ? hit.release : null;
}

/** At most this many episodes are looked up by air date in one search. */
const DATE_QUERIES = 6;

/**
 * Searches by air date for the newest wanted episodes, the way indexers file news and talk shows
 * ("20.20.2025.10.17"): Newznab takes the year as the season and "MM/DD" as the episode.
 */
function dateQueries(ctx: AppContext, row: MonitoredRow, target: Target): SearchQuery[] {
  const m = ctx.db.select().from(media).where(and(eq(media.kind, row.kind), eq(media.tmdbId, row.tmdbId))).get();
  return (target.episodes ?? [])
    .filter((e) => e.airDate)
    .sort((a, b) => b.airDate!.localeCompare(a.airDate!))
    .slice(0, DATE_QUERIES)
    .map((e) => ({ type: 'tvsearch' as const, q: queryText(row.title), tvdbId: m?.tvdbId, season: Number(e.airDate!.slice(0, 4)), episode: `${e.airDate!.slice(5, 7)}/${e.airDate!.slice(8, 10)}`, categories: CATEGORIES.tv }));
}

/** Every episode of a season (or just one) as a manual-search target, for when nothing in it is wanted. */
function seasonEpisodes(ctx: AppContext, monitoredId: number, season: number, episode?: number): NonNullable<Target['episodes']> {
  const eps = ctx.db
    .select({ episode: monitoredEpisodes.episode, absolute: monitoredEpisodes.absoluteNumber })
    .from(monitoredEpisodes)
    .where(and(eq(monitoredEpisodes.monitoredId, monitoredId), eq(monitoredEpisodes.season, season)))
    .all()
    .filter((e) => episode === undefined || e.episode === episode);
  const list: { episode: number; absolute?: number | null }[] = eps.length ? eps : [{ episode: episode ?? 1 }];
  return list.map((e) => ({ season, episode: e.episode, absolute: e.absolute ?? null, currentQuality: null }));
}

/** For an Upgrade: what to look for and under which profile, instead of what's wanted. */
export interface SearchOverride {
  target: Target;
  profile: Profile;
  /** Release names already on disk, which are never "better" than themselves. */
  exclude?: Set<string>;
}

export async function searchMonitored(ctx: AppContext, row: MonitoredRow, filter?: SearchFilter, override?: SearchOverride): Promise<SearchResult> {
  const profile = override?.profile ?? searchProfile(ctx, row.profileId);
  const target = override?.target ?? wantedTarget(ctx, { ...row, monitored: true }, filter) ?? {
    kind: row.kind,
    title: row.title,
    year: row.year,
    // Nothing wanted: still show results for a manual search, judged as if missing.
    episodes: filter?.season !== undefined ? seasonEpisodes(ctx, row.id, filter.season, filter.episode) : undefined,
  };
  if (!profile) return { decisions: [], errors: ['Quality profile is missing'] };
  const all: Release[] = [];
  const errors: string[] = [];
  const run = async (queries: SearchQuery[]) => {
    for (const q of queries) {
      const r = await searchAll(ctx, q);
      all.push(...r.releases);
      errors.push(...r.errors);
    }
  };
  const bl = blocked(ctx, row.id);
  const opts = decideOptions(ctx, row);
  const judge = () =>
    [...new Map(all.map((r) => [r.title, r])).values()].map((r) => {
      const d = decide(r, target, profile, bl, opts);
      if (!override?.exclude?.has(r.title)) return d;
      return { ...d, accepted: false, delayedUntil: null, rejections: [...d.rejections, 'This is the file already on disk'] };
    });
  await run(queriesFor(ctx, row, target));
  let judged = judge();
  // Nothing by season and episode: news and talk shows (Dateline, 20/20) are often filed by air date instead,
  // even when some of their episodes do carry SxxEyy names.
  if (row.kind === 'show' && row.seriesType !== 'anime' && !judged.some((d) => d.accepted)) {
    await run(dateQueries(ctx, row, target));
    judged = judge();
  }
  const decisions = judged.sort((a, b) => Number(b.accepted) - Number(a.accepted) || byPreference(a, b));
  for (const d of decisions) recentReleases.set(`${row.id}:${d.release.guid}`, { release: d.release, covers: d.covers, at: Date.now() });
  if (recentReleases.size > 5000) for (const k of [...recentReleases.keys()].slice(0, 1000)) recentReleases.delete(k);
  ctx.db.update(monitored).set({ lastSearchAt: Date.now() }).where(eq(monitored.id, row.id)).run();
  return { decisions, errors: [...new Set(errors)] };
}

export function pickClient(ctx: AppContext, protocol: 'torrent' | 'usenet') {
  const row = ctx.db
    .select()
    .from(downloadClients)
    .where(and(eq(downloadClients.enabled, true), eq(downloadClients.protocol, protocol)))
    .orderBy(asc(downloadClients.priority))
    .get();
  if (!row) return null;
  return {
    row,
    client: createClient({ type: row.type as DownloadClientType, name: row.name, url: row.url, username: row.username, password: openSecret(ctx, row.password) }),
  };
}

/** Sends a release to a download client and records it for tracking and import. */
export async function grab(ctx: AppContext, release: Release, row: MonitoredRow | null, opts: { covers?: Decision['covers']; userId?: number | null; quality?: string; warning?: string | null; destination?: string | null; replace?: boolean; issueId?: number | null }) {
  const picked = pickClient(ctx, release.protocol);
  if (!picked) throw new Error(`No ${release.protocol === 'torrent' ? 'torrent' : 'Usenet'} download client is set up`);
  // A root folder can have its own category (e.g. "kids-tv"), so the client files it separately.
  const category = (row && rootOf(ctx, row).category) || picked.row.category;
  const dl = ctx.db
    .insert(downloads)
    .values({
      clientId: picked.row.id,
      monitoredId: row?.id ?? null,
      episodes: opts.covers ? JSON.stringify(opts.covers) : null,
      title: release.title,
      quality: opts.quality ?? null,
      size: release.size,
      protocol: release.protocol,
      indexer: release.indexer,
      status: 'queued',
      sourceUrl: null,
      category,
      warning: opts.warning ?? null,
      destination: opts.destination ?? null,
      addedBy: opts.userId ?? null,
      addedAt: Date.now(),
      replaceFile: opts.replace ?? false,
      issueId: opts.issueId ?? null,
    })
    .returning()
    .get();
  try {
    const id = await picked.client.add(release.downloadUrl, { category, tag: `mm-${dl.id}`, title: release.title });
    ctx.db.update(downloads).set({ downloadId: id }).where(eq(downloads.id, dl.id)).run();
  } catch (err) {
    ctx.db.update(downloads).set({ status: 'failed', error: (err as Error).message }).where(eq(downloads.id, dl.id)).run();
    throw err;
  }
  return dl.id;
}

/** Searches and grabs the best release(s) for everything wanted on a title. Returns how many were grabbed. */
export async function autoSearch(ctx: AppContext, row: MonitoredRow, filter?: SearchFilter): Promise<number> {
  return (await explainedSearch(ctx, row, filter)).grabbed;
}

/** "season:episode" keys of a download's episodes column. */
function keysOf(episodes: string): string[] {
  const c = JSON.parse(episodes) as { season: number; episodes: number[] };
  return c.episodes.map((e) => `${c.season}:${e}`);
}

/** What the episode label of a search is, such as "S06E01" or "season 6". */
function scopeLabel(row: MonitoredRow, filter?: SearchFilter) {
  if (row.kind === 'movie' || filter?.season === undefined) return row.title;
  const pad = (n: number) => String(n).padStart(2, '0');
  return filter.episode !== undefined ? `S${pad(filter.season)}E${pad(filter.episode)}` : `season ${filter.season}`;
}

/**
 * An automatic search that also says why nothing was grabbed (nothing wanted, nothing found, every
 * release rejected, already downloading, or the download client refused it), for the Search buttons.
 */
export async function explainedSearch(ctx: AppContext, row: MonitoredRow, filter?: SearchFilter, tag?: GrabExtras): Promise<{ grabbed: number; message: string; errors: string[] }> {
  const label = scopeLabel(row, filter);
  const target = wantedTarget(ctx, row, filter);
  if (!target) {
    if (filter?.missingOnly) return { grabbed: 0, errors: [], message: `Nothing missing for ${label}: ${row.kind === 'show' ? 'every monitored episode that has aired has a file' : 'it has a file'}.` };
    return { grabbed: 0, errors: [], message: `Nothing to search for: ${label} already has a file at the profile's cutoff${row.kind === 'show' ? ", or hasn't aired yet" : ''}.` };
  }
  const searched = await searchMonitored(ctx, row, filter);
  const { errors } = searched;
  let { decisions } = searched;
  // A title whose releases are always over the limit (long episodes, say) gets a limit that fits them.
  const tracked = !filter?.replace && !tag?.allowOversize;
  let raisedToMb: number | null = null;
  if (tracked) ({ row, decisions, raisedToMb } = adaptSizeLimit(ctx, row, target, decisions, maxSizeFor(ctx, row)));
  // A title that only ever comes in below its profile (an old cartoon in 480p) takes the best of those.
  let lowered = false;
  if (tracked) {
    const profile = searchProfile(ctx, row.profileId);
    if (profile) ({ row, decisions, lowered } = adaptLowerQuality(ctx, row, target, decisions, profile, (d, now) => decide(d.release, target, profile, blocked(ctx, now.id), decideOptions(ctx, now))));
  }
  const notes: string[] = [];
  const grabbed = await grabBest(ctx, row, decisions, notes, tag);
  if (!tag) retryAfterDelay(ctx, row, decisions);
  // What the notification center says about anything still not grabbed.
  if (tracked || tag?.allowOversize) recordOutcome(ctx, row, target, decisions, maxSizeFor(ctx, row));
  const raised =
    (raisedToMb ? ` Its size limit was raised to ${(raisedToMb / 1024).toFixed(1).replace(/\.0$/, '')} GB, since only bigger releases kept turning up.` : '') +
    (lowered ? ' Only lower qualities than its profile keeps turning up, so it now takes the best of those (and still upgrades when a better copy appears).' : '');
  if (grabbed) return { grabbed, errors, message: `Grabbed ${grabbed === 1 ? 'a release' : `${grabbed} releases`} for ${label}. It's on Downloads.${raised}` };
  if (notes.length) return { grabbed, errors, message: `Nothing grabbed for ${label}. ${[...new Set(notes)].join(' ')}` };
  if (!decisions.length) return { grabbed, errors, message: `No releases found for ${label}.` };
  // Every release was rejected: name the most common reason, so it can be fixed or overridden with Manual.
  const counts = new Map<string, number>();
  for (const d of decisions) for (const r of new Set(d.rejections)) counts.set(r, (counts.get(r) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return { grabbed, errors, message: `Found ${decisions.length} release(s) for ${label}, but none fit${top ? `: ${top[0]} (${top[1]})` : ''}. Manual shows each one and why.` };
}

/**
 * Grabs the best accepted decisions without overlapping what's already downloading. When notes is
 * given, the reason each accepted release was not grabbed is added to it.
 */
export async function grabBest(ctx: AppContext, row: MonitoredRow, decisions: Decision[], notes?: string[], grabOpts: GrabExtras = {}): Promise<number> {
  const active = activeDownloads(ctx, row.id);
  if (row.kind === 'movie') {
    if (active.length) {
      notes?.push(`Already downloading ${active[0]!.title} (${active[0]!.status}). Remove it on Downloads to search again.`);
      return 0;
    }
    const best = bestDecision(decisions);
    if (!best) return 0;
    try {
      await grabWithWarning(ctx, row, best, grabOpts);
    } catch (err) {
      if (best.oversize !== null && !grabOpts.allowOversize && ctx.settings.get('downloading').oversize === 'skip') {
        notes?.push('Only releases over the size limit were found, and Settings → Media management skips those.');
        return 0;
      }
      throw err;
    }
    return 1;
  }
  const taken = new Set<string>();
  for (const a of active) if (a.episodes) keysOf(a.episodes).forEach((k) => taken.add(k));
  let grabbed = 0;
  const ordered = decisions
    .filter((x) => x.accepted)
    .sort((a, b) => Number(a.oversize !== null) - Number(b.oversize !== null) || (b.covers?.episodes.length ?? 0) - (a.covers?.episodes.length ?? 0) || b.score - a.score);
  for (const d of ordered) {
    const keys = (d.covers?.episodes ?? []).map((e) => `${d.covers!.season}:${e}`);
    if (!keys.length) continue;
    const busy = keys.find((k) => taken.has(k));
    if (busy) {
      const by = active.find((a) => a.episodes && keysOf(a.episodes).includes(busy));
      if (by) notes?.push(`Already downloading ${by.title} (${by.status}). Remove it on Downloads to search again.`);
      continue;
    }
    try {
      await grabWithWarning(ctx, row, d, grabOpts);
      keys.forEach((k) => taken.add(k));
      grabbed++;
    } catch (err) {
      // try the next candidate
      notes?.push(`${d.release.title} couldn't be sent: ${(err as Error).message}.`);
    }
  }
  return grabbed;
}

/** Who a grab is for, and whether its import replaces the file on disk (an Upgrade). */
export interface GrabExtras {
  userId?: number | null;
  /** Replaces the file on disk even if it looks as good (an Upgrade, or a fix for a problem report). */
  replace?: boolean;
  /** The problem report this download fixes; it's marked fixed once the download is imported. */
  issueId?: number | null;
  /** Grab a release over the size limit (with its warning) even when oversize ones are held or skipped. */
  allowOversize?: boolean;
}

/**
 * Grabs an automatic pick. One over the size limit (only picked when nothing smaller was found) is
 * grabbed with a warning, held for a manager to confirm, or skipped (Settings → Media management).
 */
async function grabWithWarning(ctx: AppContext, row: MonitoredRow, d: Decision, extras: GrabExtras = {}) {
  const warning = d.oversize !== null ? oversizeWarning(ctx, row, d) : null;
  const mode = extras.allowOversize ? 'warn' : ctx.settings.get('downloading').oversize;
  if (warning && mode === 'skip') throw new Error('Only releases over the size limit were found');
  if (warning && mode === 'ask') {
    holdRelease(ctx, d, row, warning, extras);
    notify(ctx, { event: 'download.warning', title: 'Confirm a big download', message: `${row.title}: ${warning} It waits on Downloads until you confirm it.`, data: { kind: row.kind, tmdbId: row.tmdbId, release: d.release.title } });
    return;
  }
  await grab(ctx, d.release, row, { covers: d.covers, quality: d.parsed.quality, warning, userId: extras.userId, replace: extras.replace, issueId: extras.issueId });
  if (warning) notify(ctx, { event: 'download.warning', title: 'Download over the size limit', message: `${row.title}: ${warning}`, data: { kind: row.kind, tmdbId: row.tmdbId, release: d.release.title } });
}

/** Records an oversize pick as "held" on Downloads; nothing is sent to a client until it's confirmed. */
function holdRelease(ctx: AppContext, d: Decision, row: MonitoredRow, warning: string, extras: GrabExtras = {}) {
  ctx.db
    .insert(downloads)
    .values({
      monitoredId: row.id,
      episodes: d.covers ? JSON.stringify(d.covers) : null,
      title: d.release.title,
      quality: d.parsed.quality,
      size: d.release.size,
      protocol: d.release.protocol,
      indexer: d.release.indexer,
      status: 'held',
      warning,
      heldRelease: sealSecret(ctx, JSON.stringify(d.release)),
      addedBy: extras.userId ?? null,
      addedAt: Date.now(),
      replaceFile: extras.replace ?? false,
      issueId: extras.issueId ?? null,
    })
    .run();
}

/** Sends a held release to the download client. The held row is replaced by the real download. */
export async function confirmHeld(ctx: AppContext, id: number, userId: number | null): Promise<number> {
  const held = ctx.db.select().from(downloads).where(and(eq(downloads.id, id), eq(downloads.status, 'held'))).get();
  if (!held?.heldRelease || !held.monitoredId) throw new Error('That download is no longer waiting');
  const row = ctx.db.select().from(monitored).where(eq(monitored.id, held.monitoredId)).get();
  if (!row) throw new Error('The movie or show was removed');
  const release = JSON.parse(openSecret(ctx, held.heldRelease)) as Release;
  const covers = held.episodes ? (JSON.parse(held.episodes) as NonNullable<Decision['covers']>) : undefined;
  // The held row stays until the client has the release, so a failed send can be tried again.
  const newId = await grab(ctx, release, row, { covers, quality: held.quality ?? undefined, warning: held.warning, userId, replace: held.replaceFile, issueId: held.issueId });
  ctx.db.delete(downloads).where(eq(downloads.id, id)).run();
  return newId;
}

/**
 * Upgrade: looks for a better copy of what's on disk under the title's profile and grabs it; the
 * import replaces the old file. It runs even with upgrades turned off (the button is the say-so),
 * and judges files by what they really are (see upgradeTarget), not only what was recorded.
 */
export async function upgradeSearch(ctx: AppContext, row: MonitoredRow, filter: SearchFilter = {}, userId: number | null = null): Promise<{ grabbed: number; message: string; errors: string[] }> {
  const label = scopeLabel(row, filter);
  const base = getProfile(ctx, row.profileId);
  if (!base) return { grabbed: 0, errors: [], message: 'The quality profile is missing. Pick another one.' };
  const profile = { ...base, upgradesAllowed: true };
  const target = upgradeTarget(ctx, row, profile, filter);
  if (!target) return { grabbed: 0, errors: [], message: `Nothing to upgrade: ${label} has no file below the "${profile.name}" cutoff (${profile.cutoff}).` };
  // The release already on disk isn't an upgrade of itself.
  const exclude = new Set<string>();
  if (row.kind === 'movie') {
    if (row.fileRelease) exclude.add(row.fileRelease);
  } else {
    for (const e of ctx.db.select({ r: monitoredEpisodes.fileRelease }).from(monitoredEpisodes).where(eq(monitoredEpisodes.monitoredId, row.id)).all()) if (e.r) exclude.add(e.r);
  }
  const { decisions, errors } = await searchMonitored(ctx, row, filter, { target, profile, exclude });
  const notes: string[] = [];
  const grabbed = await grabBest(ctx, row, decisions, notes, { userId, replace: true });
  const from = target.kind === 'movie' ? ` (now ${target.currentQuality})` : '';
  if (grabbed) return { grabbed, errors, message: `Upgrading ${label}${from}: grabbed ${grabbed === 1 ? 'a release' : `${grabbed} releases`}. The old file is replaced when it's imported. Follow it on Downloads.` };
  if (notes.length) return { grabbed, errors, message: `Nothing grabbed for ${label}. ${[...new Set(notes)].join(' ')}` };
  if (!decisions.length) return { grabbed, errors, message: `No releases found for ${label}.` };
  const counts = new Map<string, number>();
  for (const d of decisions) for (const r of new Set(d.rejections)) counts.set(r, (counts.get(r) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return { grabbed, errors, message: `Found ${decisions.length} release(s) for ${label}, but none is a better fit for "${profile.name}"${from}${top ? `: ${top[0]} (${top[1]})` : ''}. Manual search shows each one and why.` };
}
