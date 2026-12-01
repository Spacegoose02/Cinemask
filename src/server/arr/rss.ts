import { and, asc, eq, isNull, lt, or } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { monitored, type MediaKind } from '../db/schema.js';
import { decide, type Decision } from './decision.js';
import { CATEGORIES, searchIndexer } from './indexers.js';
import { wantedTarget, type MonitoredRow } from './monitor.js';
import { normalizeTitle, parseRelease } from './parser.js';
import { getProfile } from './profiles.js';
import { autoSearch, decideOptions, enabledIndexers, grabBest, maxSizeFor, retryAfterDelay } from './search.js';
import { recordOutcome } from '../notices/outcomes.js';
import { blocklist } from '../db/schema.js';

/**
 * Checks each indexer's latest releases and grabs anything that matches a monitored title.
 * Cheap: one request per indexer, no per-title searching.
 */
export async function rssSync(ctx: AppContext): Promise<{ checked: number; grabbed: number }> {
  const rows = ctx.db.select().from(monitored).where(eq(monitored.monitored, true)).all();
  if (!rows.length) return { checked: 0, grabbed: 0 };
  const byTitle = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = normalizeTitle(r.title);
    byTitle.set(k, [...(byTitle.get(k) ?? []), r]);
  }
  let checked = 0;
  let grabbed = 0;
  const perTitle = new Map<number, Decision[]>();
  const delayed = new Map<number, Decision[]>();
  for (const idx of enabledIndexers(ctx)) {
    let releases;
    try {
      releases = await searchIndexer(idx, { type: 'search', categories: [...CATEGORIES.movies, ...CATEGORIES.tv], limit: 100 });
    } catch {
      continue;
    }
    for (const rel of releases) {
      checked++;
      const parsed = parseRelease(rel.title);
      const candidates = byTitle.get(normalizeTitle(parsed.title)) ?? byTitle.get(normalizeTitle(parsed.title.replace(/ (19|20)\d{2}$/, ''))) ?? [];
      for (const row of candidates) {
        const target = wantedTarget(ctx, row);
        const profile = getProfile(ctx, row.profileId);
        if (!target || !profile) continue;
        const bl = new Set(ctx.db.select({ t: blocklist.releaseTitle }).from(blocklist).where(eq(blocklist.monitoredId, row.id)).all().map((b) => b.t));
        const d = decide(rel, target, profile, bl, decideOptions(ctx, row));
        if (d.accepted) perTitle.set(row.id, [...(perTitle.get(row.id) ?? []), d]);
        else if (d.delayedUntil) delayed.set(row.id, [...(delayed.get(row.id) ?? []), d]);
      }
    }
  }
  for (const [id, decisions] of perTitle) {
    const row = rows.find((r) => r.id === id)!;
    grabbed += await grabBest(ctx, row, decisions).catch(() => 0);
    // What it saw but couldn't grab (only too-big releases, say) goes on the Notifications page, for
    // just the episodes these releases are about: RSS only shows the newest releases, so it says
    // nothing about the rest.
    const target = wantedTarget(ctx, row);
    if (!target) continue;
    const seen = target.kind === 'movie' ? target : { ...target, episodes: (target.episodes ?? []).filter((e) => decisions.some((d) => d.covers?.season === e.season && d.covers.episodes.includes(e.episode))) };
    if (seen.kind === 'movie' || seen.episodes?.length) recordOutcome(ctx, row, seen, decisions, maxSizeFor(ctx, row));
  }
  for (const [id, decisions] of delayed) if (!perTitle.has(id)) retryAfterDelay(ctx, rows.find((r) => r.id === id)!, decisions);
  return { checked, grabbed };
}

/** Periodic full search for missing items, oldest-searched first, a few at a time to be kind to indexers. */
export async function searchMissing(ctx: AppContext, hours: number, batch = 10): Promise<number> {
  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  // Titles with nothing wanted are never searched, so they never stop being "oldest searched". Walk
  // past them rather than taking a fixed few from the top, or they'd crowd out the ones missing something.
  const rows: MonitoredRow[] = [];
  for (const r of ctx.db
    .select()
    .from(monitored)
    .where(and(eq(monitored.monitored, true), or(isNull(monitored.lastSearchAt), lt(monitored.lastSearchAt, cutoff))))
    .orderBy(asc(monitored.lastSearchAt))
    .all()) {
    if (wantedTarget(ctx, r)) rows.push(r);
    if (rows.length >= batch) break;
  }
  let grabbed = 0;
  for (const r of rows) grabbed += await autoSearch(ctx, r).catch(() => 0);
  return grabbed;
}

/** Monitored movies or shows with something that has no file yet (aired, monitored episodes for shows). */
export function missingTitles(ctx: AppContext, kind: MediaKind): MonitoredRow[] {
  return ctx.db
    .select()
    .from(monitored)
    .where(eq(monitored.kind, kind))
    .orderBy(asc(monitored.title))
    .all()
    .filter((r) => r.monitored && wantedTarget(ctx, r, { missingOnly: true }));
}

const bulkRunning = new Set<MediaKind>();

export const bulkSearchRunning = (kind: MediaKind) => bulkRunning.has(kind);

/**
 * "Search all missing": searches each title in turn, with a pause between them so indexers
 * (Prowlarr's especially) aren't asked for hundreds of searches at once. Returns how many releases were grabbed.
 */
export async function searchAllMissing(ctx: AppContext, kind: MediaKind, rows: MonitoredRow[], pauseMs = 3000): Promise<number> {
  bulkRunning.add(kind);
  let grabbed = 0;
  try {
    for (const [i, r] of rows.entries()) {
      if (i) await new Promise((resolve) => setTimeout(resolve, pauseMs));
      grabbed += await autoSearch(ctx, r, { missingOnly: true }).catch(() => 0);
    }
  } finally {
    bulkRunning.delete(kind);
  }
  return grabbed;
}
