import { and, eq, inArray } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { audit } from '../audit/log.js';
import { downloads, monitored, searchOutcomes, type SearchOutcome } from '../db/schema.js';
import type { Decision, Target } from '../arr/decision.js';
import type { MonitoredRow } from '../arr/monitor.js';
import { notify } from '../notify/service.js';

const MB = 1024 ** 2;
const GB = 1024 ** 3;
/** Raised limits are rounded up to this, so 5.2 GB becomes 5.5 GB rather than 5,325 MB. */
const STEP_MB = 512;

/** A movie is one "episode" -1/-1, so movies and episodes share one table and one code path. */
export interface ItemKey {
  season: number;
  episode: number;
}
export const MOVIE_KEY: ItemKey = { season: -1, episode: -1 };
const keyText = (k: ItemKey) => `${k.season}:${k.episode}`;

/** What a search was looking for, one key per episode (or the movie). */
export function wantedKeys(target: Target): ItemKey[] {
  return target.kind === 'movie' ? [MOVIE_KEY] : (target.episodes ?? []).map((e) => ({ season: e.season, episode: e.episode }));
}

/** A release that is about this episode (or movie) at all: the right title, and for shows, covering it. */
function relevant(d: Decision, k: ItemKey, target: Target): boolean {
  if (d.rejections.includes('Title does not match')) return false;
  if (target.kind === 'movie') return !d.rejections.includes('Looks like a TV episode');
  return Boolean(d.covers && d.covers.season === k.season && d.covers.episodes.includes(k.episode));
}

/** Smallest size (per episode or movie) of the releases that fit in every way but size, or null when something within the limit fits. */
function onlyOversize(decisions: Decision[], k: ItemKey, target: Target): number | null {
  const fits = decisions.filter((d) => d.accepted && relevant(d, k, target));
  if (!fits.length || fits.some((d) => d.oversize === null)) return null;
  return Math.min(...fits.map((d) => d.oversize!));
}

/** "season:episode" keys of a title's downloads still in progress (held ones included), or "*" for a movie with one. */
function busyKeys(ctx: AppContext, monitoredId: number): Set<string> {
  const rows = ctx.db
    .select({ episodes: downloads.episodes })
    .from(downloads)
    .where(and(eq(downloads.monitoredId, monitoredId), inArray(downloads.status, ['held', 'queued', 'downloading', 'paused', 'completed', 'importing'])))
    .all();
  const out = new Set<string>();
  for (const r of rows) {
    if (!r.episodes) {
      out.add('*');
      continue;
    }
    const c = JSON.parse(r.episodes) as { season: number; episodes: number[] };
    for (const e of c.episodes) out.add(`${c.season}:${e}`);
  }
  return out;
}

/** The most common reason relevant releases were turned down, leaving out the size (which is soft). */
function topRejection(rel: Decision[]): string | null {
  const counts = new Map<string, number>();
  for (const d of rel) for (const r of new Set(d.rejections)) counts.set(r, (counts.get(r) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * Remembers, per episode or movie a search wanted, why nothing was grabbed for it: everything found
 * was over the size limit, everything found was rejected (and the main reason), or nothing was found.
 * What was grabbed or is waiting on Downloads loses its row. Releases held back only by the delay
 * profile aren't recorded, since the search runs again by itself once the delay is over.
 */
export function recordOutcome(ctx: AppContext, row: MonitoredRow, target: Target, decisions: Decision[], sizeLimit: number | null) {
  const busy = busyKeys(ctx, row.id);
  const now = Date.now();
  for (const k of wantedKeys(target)) {
    const where = and(eq(searchOutcomes.monitoredId, row.id), eq(searchOutcomes.season, k.season), eq(searchOutcomes.episode, k.episode));
    const covered = target.kind === 'movie' ? busy.size > 0 : busy.has(keyText(k));
    const rel = decisions.filter((d) => relevant(d, k, target));
    if (covered || rel.some((d) => d.delayedUntil !== null)) {
      ctx.db.delete(searchOutcomes).where(where).run();
      continue;
    }
    const smallest = onlyOversize(decisions, k, target);
    let reason: SearchOutcome;
    let detail: string | null = null;
    if (smallest !== null) reason = 'oversize';
    else if (rel.some((d) => d.accepted)) {
      reason = 'rejected';
      detail = "A fitting release couldn't be sent to the download client";
    } else if (rel.length) {
      reason = 'rejected';
      detail = topRejection(rel);
    } else reason = 'not_found';
    const values = { reason, detail, found: rel.length, smallest, sizeLimit: smallest !== null ? sizeLimit : null, searchedAt: now };
    ctx.db
      .insert(searchOutcomes)
      .values({ monitoredId: row.id, ...k, ...values })
      .onConflictDoUpdate({ target: [searchOutcomes.monitoredId, searchOutcomes.season, searchOutcomes.episode], set: values })
      .run();
  }
}

/** Drops what's remembered about a title's searches (it was grabbed by hand, say). */
export function forgetOutcomes(ctx: AppContext, monitoredId: number, keys?: ItemKey[]) {
  if (!keys) {
    ctx.db.delete(searchOutcomes).where(eq(searchOutcomes.monitoredId, monitoredId)).run();
    return;
  }
  for (const k of keys) ctx.db.delete(searchOutcomes).where(and(eq(searchOutcomes.monitoredId, monitoredId), eq(searchOutcomes.season, k.season), eq(searchOutcomes.episode, k.episode))).run();
}

const gbText = (mb: number) => `${(mb / 1024).toFixed(1).replace(/\.0$/, '')} GB`;

/**
 * Adapts a title's size limit to what its releases really are. Each search where something wanted was
 * only found over the limit is a strike; after autoRaiseSizeAfter strikes in a row the title's own limit
 * is raised to fit the smallest of them (rounded up to the next 0.5 GB, never past the cap), so this
 * search and later ones grab on their own. Moonshiners episodes run long and big: this is for them.
 * Only when oversize releases are held or skipped; in "warn" mode they're grabbed anyway.
 * Returns the decisions judged against the new limit, and the title as it is now.
 */
export function adaptSizeLimit(ctx: AppContext, row: MonitoredRow, target: Target, decisions: Decision[], currentLimit: number | null): { row: MonitoredRow; decisions: Decision[]; raisedToMb: number | null } {
  const s = ctx.settings.get('downloading');
  const unchanged = { row, decisions, raisedToMb: null };
  if (s.oversize === 'warn' || !s.autoRaiseSizeAfter || !row.autoSize || currentLimit === null) return unchanged;
  const stuck = wantedKeys(target)
    .map((k) => onlyOversize(decisions, k, target))
    .filter((n): n is number => n !== null);
  if (!stuck.length) {
    // Something within the limit turned up (or nothing at all): the run of strikes is over.
    if (row.oversizeStrikes && decisions.some((d) => d.accepted && d.oversize === null)) {
      ctx.db.update(monitored).set({ oversizeStrikes: 0 }).where(eq(monitored.id, row.id)).run();
      return { ...unchanged, row: { ...row, oversizeStrikes: 0 } };
    }
    return unchanged;
  }
  const strikes = row.oversizeStrikes + 1;
  const cap = (row.kind === 'movie' ? s.autoRaiseMaxMovieGb : s.autoRaiseMaxEpisodeGb) * GB;
  // Fit as many of the stuck episodes as the cap allows.
  const fits = stuck.filter((n) => n <= cap);
  if (strikes < s.autoRaiseSizeAfter || !fits.length) {
    ctx.db.update(monitored).set({ oversizeStrikes: strikes }).where(eq(monitored.id, row.id)).run();
    return { ...unchanged, row: { ...row, oversizeStrikes: strikes } };
  }
  const needed = Math.max(...fits);
  const newMb = Math.min(Math.ceil(needed / MB / STEP_MB) * STEP_MB, Math.floor(cap / MB));
  const newBytes = newMb * MB;
  if (newBytes < needed || newBytes <= currentLimit) {
    ctx.db.update(monitored).set({ oversizeStrikes: strikes }).where(eq(monitored.id, row.id)).run();
    return { ...unchanged, row: { ...row, oversizeStrikes: strikes } };
  }
  const changes = { maxSizeMb: newMb, oversizeStrikes: 0, sizeRaisedAt: Date.now(), sizeRaisedFrom: row.maxSizeMb };
  ctx.db.update(monitored).set(changes).where(eq(monitored.id, row.id)).run();
  // Big picks waiting for a confirmation are judged again under the new limit by this same search.
  ctx.db.delete(downloads).where(and(eq(downloads.monitoredId, row.id), eq(downloads.status, 'held'))).run();
  const from = gbText(currentLimit / MB);
  const per = row.kind === 'show' ? ' per episode' : '';
  audit(ctx.db, null, 'monitored.size_raised', { target: row.title, user: null, details: { fromMb: Math.round(currentLimit / MB), toMb: newMb, strikes } });
  notify(ctx, {
    event: 'download.warning',
    title: 'Size limit raised',
    message: `${row.title}: ${strikes} searches in a row found only releases over the ${from} limit, so its limit is now ${gbText(newMb)}${per}. Undo it in the notification center.`,
    data: { kind: row.kind, tmdbId: row.tmdbId },
  });
  return {
    row: { ...row, ...changes },
    decisions: decisions.map((d) => (d.oversize !== null && d.oversize <= newBytes ? { ...d, oversize: null } : d)),
    raisedToMb: newMb,
  };
}

const HOUR = 60 * 60 * 1000;
/** A run of low-quality strikes must span at least this long, so a new episode gets time for its HD copies to appear. */
export const LOWER_QUALITY_MIN_SPAN = 24 * HOUR;

/** Something wanted was found, but only below the profile's qualities: every release that's otherwise fine is too low. */
function onlyBelowProfile(decisions: Decision[], k: ItemKey, target: Target): boolean {
  const rel = decisions.filter((d) => relevant(d, k, target));
  if (rel.some((d) => d.accepted || d.delayedUntil !== null)) return false;
  return rel.some((d) => d.belowProfile && d.rejections.length === 1 && d.rejections[0]!.includes(' is not allowed by '));
}

/**
 * Lets a title take the best release below its profile once its searches keep finding nothing else.
 * Each search where something wanted was only found below the profile is a strike; after
 * acceptLowerQualityAfter strikes in a row, the first at least a day before, the title takes lower
 * qualities from then on (its profile is left alone, so a better copy still replaces the file when
 * upgrades are on). rejudge decides a release again under the title as it is now.
 */
export function adaptLowerQuality(
  ctx: AppContext,
  row: MonitoredRow,
  target: Target,
  decisions: Decision[],
  profile: { name: string },
  rejudge: (d: Decision, row: MonitoredRow) => Decision,
): { row: MonitoredRow; decisions: Decision[]; lowered: boolean } {
  const after = ctx.settings.get('downloading').acceptLowerQualityAfter;
  const unchanged = { row, decisions, lowered: false };
  if (!after || !row.autoQuality || row.lowerQualityAt !== null) return unchanged;
  const stuck = wantedKeys(target).some((k) => onlyBelowProfile(decisions, k, target));
  if (!stuck) {
    // Something the profile allows turned up: the run of strikes is over.
    if (row.lowQualityStrikes && decisions.some((d) => d.accepted)) {
      const reset = { lowQualityStrikes: 0, lowQualitySince: null };
      ctx.db.update(monitored).set(reset).where(eq(monitored.id, row.id)).run();
      return { ...unchanged, row: { ...row, ...reset } };
    }
    return unchanged;
  }
  const now = Date.now();
  const strikes = row.lowQualityStrikes + 1;
  const since = row.lowQualitySince ?? now;
  if (strikes < after || now - since < LOWER_QUALITY_MIN_SPAN) {
    ctx.db.update(monitored).set({ lowQualityStrikes: strikes, lowQualitySince: since }).where(eq(monitored.id, row.id)).run();
    return { ...unchanged, row: { ...row, lowQualityStrikes: strikes, lowQualitySince: since } };
  }
  const changes = { lowerQualityAt: now, lowQualityStrikes: 0, lowQualitySince: null };
  ctx.db.update(monitored).set(changes).where(eq(monitored.id, row.id)).run();
  const next = { ...row, ...changes };
  audit(ctx.db, null, 'monitored.lower_quality_allowed', { target: row.title, user: null, details: { profile: profile.name, strikes } });
  notify(ctx, {
    event: 'download.warning',
    title: 'Taking a lower quality',
    message: `${row.title}: ${strikes} searches in a row found only releases below "${profile.name}", so it now takes the best of those and upgrades when a better copy appears. Undo it in the notification center.`,
    data: { kind: row.kind, tmdbId: row.tmdbId },
  });
  return { row: next, decisions: decisions.map((d) => (d.belowProfile ? rejudge(d, next) : d)), lowered: true };
}
