import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { and, desc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { collectionItems, collections, downloads, media, monitored, monitoredEpisodes, noticeDismissals, searchOutcomes } from '../db/schema.js';
import { missingOverview } from '../arr/overview.js';
import { defaultMaxSize } from '../arr/search.js';
import { getProfile } from '../arr/profiles.js';
import { isBelowProfile } from '../arr/decision.js';
import { findVideos, reviewDir } from '../arr/importer.js';
import { availabilityFor } from '../library/service.js';
import { localDay } from '../lib/dates.js';

export const NOTICE_TYPES = ['oversize', 'held', 'size_raised', 'quality_lowered', 'rejected', 'failed', 'stalled', 'review', 'not_found', 'partial_season', 'collection_gap'] as const;
export type NoticeType = (typeof NOTICE_TYPES)[number];

/** What a button on a notice does; the page maps each one to an existing API call. */
export type NoticeAction = 'grab_anyway' | 'raise_limit' | 'undo_raise' | 'allow_lower' | 'undo_lower' | 'search' | 'confirm' | 'remove' | 'retry_import' | 'review' | 'get_missing' | 'manual';

export interface Notice {
  /** Stable for the same problem, so a dismissal sticks; the fingerprint changes when the problem does. */
  key: string;
  fingerprint: string;
  type: NoticeType;
  /** "action" needs someone, "warning" is worth a look, "info" is good to know. */
  severity: 'action' | 'warning' | 'info';
  title: string;
  /** What it's about inside the title, such as "S14E03, S14E04" or "Season 2". */
  scope: string | null;
  message: string;
  at: number;
  link: string | null;
  posterPath: string | null;
  monitoredId: number | null;
  kind: 'movie' | 'show' | null;
  tmdbId: number | null;
  /** The episodes it's about, for searching just them. */
  episodes: { season: number; episode: number }[] | null;
  downloadId: number | null;
  collectionId: number | null;
  /** For size problems: the smallest release found and the limit, in bytes per episode or movie. */
  sizes: { smallest: number; limit: number | null } | null;
  /** For a raised limit: the limit now, in MB. */
  limitMb: number | null;
  actions: NoticeAction[];
  dismissed: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
const code = (e: { season: number; episode: number }) => `S${pad(e.season)}E${pad(e.episode)}`;
const GB = 1024 ** 3;
const gb = (n: number) => `${(n / GB).toFixed(n < 10 * GB ? 1 : 0).replace(/\.0$/, '')} GB`;
const DAY = 24 * 60 * 60 * 1000;

/** "S01E01, S01E02 and 3 more" */
function episodeList(eps: { season: number; episode: number }[], max = 4): string {
  const sorted = [...eps].sort((a, b) => a.season - b.season || a.episode - b.episode);
  const shown = sorted.slice(0, max).map(code).join(', ');
  return sorted.length > max ? `${shown} and ${sorted.length - max} more` : shown;
}

const SEVERITY_ORDER = { action: 0, warning: 1, info: 2 } as const;
const TYPE_ORDER = Object.fromEntries(NOTICE_TYPES.map((t, i) => [t, i])) as Record<NoticeType, number>;

const blank = (n: Pick<Notice, 'key' | 'fingerprint' | 'type' | 'severity' | 'title' | 'message' | 'at' | 'actions'> & Partial<Notice>): Notice => ({
  scope: null,
  link: null,
  posterPath: null,
  monitoredId: null,
  kind: null,
  tmdbId: null,
  episodes: null,
  downloadId: null,
  collectionId: null,
  sizes: null,
  limitMb: null,
  dismissed: false,
  ...n,
});

/**
 * Everything worth a manager's attention to get seasons and collections complete, in one list:
 * what searches found but couldn't grab (too big, rejected, nothing found), big downloads waiting for
 * a yes, size limits raised automatically, failed or stalled downloads, files waiting for review,
 * seasons with gaps and collections missing a movie. Worked out fresh each time from what's stored,
 * so a notice disappears by itself once its problem is gone.
 */
export function buildNotices(ctx: AppContext): Notice[] {
  const out: Notice[] = [];
  const missing = missingOverview(ctx);
  const showInfo = new Map(missing.shows.map((s) => [s.id, s]));
  const movieInfo = new Map(missing.movies.map((m) => [m.id, m]));
  const missingKeys = new Map<number, Set<string>>();
  for (const s of missing.shows) missingKeys.set(s.id, new Set(s.episodes.map((e) => `${e.season}:${e.episode}`)));

  // What's downloading (or held) per title, so a notice never asks for something already on its way.
  const active = ctx.db
    .select({ monitoredId: downloads.monitoredId, episodes: downloads.episodes })
    .from(downloads)
    .where(and(isNotNull(downloads.monitoredId), inArray(downloads.status, ['held', 'queued', 'downloading', 'paused', 'completed', 'importing'])))
    .all();
  const busy = new Map<number, Set<string>>();
  for (const a of active) {
    const set = busy.get(a.monitoredId!) ?? new Set<string>();
    if (!a.episodes) set.add('*');
    else {
      const c = JSON.parse(a.episodes) as { season: number; episodes: number[] };
      for (const e of c.episodes) set.add(`${c.season}:${e}`);
    }
    busy.set(a.monitoredId!, set);
  }
  const stillWanted = (monitoredId: number, season: number, episode: number) => {
    if (season === -1) return movieInfo.has(monitoredId) && !busy.get(monitoredId)?.size;
    const key = `${season}:${episode}`;
    return Boolean(missingKeys.get(monitoredId)?.has(key)) && !busy.get(monitoredId)?.has(key);
  };

  // ---- What searches found but couldn't grab ----
  const outcomes = ctx.db.select().from(searchOutcomes).all().filter((o) => stillWanted(o.monitoredId, o.season, o.episode));
  const groups = new Map<string, typeof outcomes>();
  for (const o of outcomes) {
    const k = `${o.monitoredId}:${o.reason}:${o.reason === 'rejected' ? (o.detail ?? '') : ''}`;
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  /** Episodes a search notice already speaks for, so the season-gap notice doesn't repeat them. */
  const explained = new Set<string>();
  for (const rows of groups.values()) {
    const first = rows[0]!;
    const isMovie = first.season === -1;
    const info = isMovie ? movieInfo.get(first.monitoredId) : showInfo.get(first.monitoredId);
    if (!info) continue;
    const eps = isMovie ? null : rows.map((r) => ({ season: r.season, episode: r.episode })).sort((a, b) => a.season - b.season || a.episode - b.episode);
    for (const r of rows) explained.add(`${r.monitoredId}:${r.season}:${r.episode}`);
    const scope = eps ? episodeList(eps) : null;
    const what = eps ? (eps.length === 1 ? 'this episode' : `these ${eps.length} episodes`) : 'it';
    const at = Math.max(...rows.map((r) => r.searchedAt));
    const base = {
      title: info.title,
      scope,
      at,
      link: isMovie ? `/movie/${info.tmdbId}` : `/tv/${info.tmdbId}`,
      posterPath: info.posterPath,
      monitoredId: first.monitoredId,
      kind: (isMovie ? 'movie' : 'show') as 'movie' | 'show',
      tmdbId: info.tmdbId,
      episodes: eps,
      fingerprint: `${first.reason}:${rows.map((r) => `${r.season}:${r.episode}`).sort().join(',')}`,
    };
    if (first.reason === 'oversize') {
      const smallest = Math.max(...rows.map((r) => r.smallest ?? 0));
      const limit = first.sizeLimit;
      const per = isMovie ? '' : ' per episode';
      out.push(
        blank({
          ...base,
          key: `oversize:${first.monitoredId}`,
          type: 'oversize',
          severity: 'action',
          message: `Found releases for ${what}, but every one is over the ${limit ? gb(limit) : 'size'} limit${limit ? per : ''} (smallest: ${gb(smallest)}). Nothing was grabbed.`,
          sizes: { smallest, limit },
          actions: ['grab_anyway', 'raise_limit', 'manual'],
        }),
      );
    } else if (first.reason === 'rejected') {
      const found = rows.reduce((n, r) => Math.max(n, r.found), 0);
      // Only qualities below the profile turned up (480p for an HD profile): offer to take the best of those.
      const quality = first.detail?.match(/^(\S+) is not allowed by "/)?.[1];
      const profileId = quality ? ctx.db.select({ id: monitored.profileId }).from(monitored).where(eq(monitored.id, first.monitoredId)).get()?.id : undefined;
      const profile = profileId ? getProfile(ctx, profileId) : null;
      const lower = Boolean(quality && profile && isBelowProfile(quality, profile));
      out.push(
        blank({
          ...base,
          key: `rejected:${first.monitoredId}:${createHash('sha1').update(first.detail ?? '').digest('hex').slice(0, 10)}`,
          type: 'rejected',
          severity: 'warning',
          message: `Found ${found} release${found === 1 ? '' : 's'} for ${what}, but none fit${first.detail ? `: ${first.detail}` : ''}.`,
          actions: lower ? ['allow_lower', 'manual'] : ['manual', 'search'],
        }),
      );
    } else {
      out.push(
        blank({
          ...base,
          key: `not_found:${first.monitoredId}`,
          type: 'not_found',
          severity: 'info',
          message: `The last search found no releases for ${what}. It's searched again by itself.`,
          actions: ['search', 'manual'],
        }),
      );
    }
  }

  // ---- Size limits raised automatically (last 30 days), with a way back ----
  const raised = ctx.db
    .select({ id: monitored.id, kind: monitored.kind, tmdbId: monitored.tmdbId, title: monitored.title, maxSizeMb: monitored.maxSizeMb, at: monitored.sizeRaisedAt, from: monitored.sizeRaisedFrom, posterPath: media.posterPath, largerFiles: monitored.largerFiles })
    .from(monitored)
    .leftJoin(media, and(eq(media.kind, monitored.kind), eq(media.tmdbId, monitored.tmdbId)))
    .where(gte(monitored.sizeRaisedAt, Date.now() - 30 * DAY))
    .all();
  for (const r of raised) {
    const before = r.from === null ? defaultMaxSize(ctx, r) : r.from ? r.from * 1024 * 1024 : null;
    out.push(
      blank({
        key: `size_raised:${r.id}`,
        fingerprint: `${r.at}`,
        type: 'size_raised',
        severity: 'info',
        title: r.title,
        message: `Its searches kept finding only releases over the ${before ? gb(before) : 'old'} limit, so its own limit was raised to ${gb((r.maxSizeMb ?? 0) * 1024 * 1024)}${r.kind === 'show' ? ' per episode' : ''}. New releases are grabbed by themselves now.`,
        at: r.at!,
        link: r.kind === 'movie' ? `/movie/${r.tmdbId}` : `/tv/${r.tmdbId}`,
        posterPath: r.posterPath ?? null,
        monitoredId: r.id,
        kind: r.kind,
        tmdbId: r.tmdbId,
        limitMb: r.maxSizeMb,
        actions: ['undo_raise'],
      }),
    );
  }

  // ---- Titles taking releases below their profile (last 30 days), with a way back ----
  const lowered = ctx.db
    .select({ id: monitored.id, kind: monitored.kind, tmdbId: monitored.tmdbId, title: monitored.title, at: monitored.lowerQualityAt, profileId: monitored.profileId, posterPath: media.posterPath })
    .from(monitored)
    .leftJoin(media, and(eq(media.kind, monitored.kind), eq(media.tmdbId, monitored.tmdbId)))
    .where(gte(monitored.lowerQualityAt, Date.now() - 30 * DAY))
    .all();
  for (const r of lowered) {
    const profile = getProfile(ctx, r.profileId);
    out.push(
      blank({
        key: `quality_lowered:${r.id}`,
        fingerprint: `${r.at}`,
        type: 'quality_lowered',
        severity: 'info',
        title: r.title,
        message: `Its searches kept finding only releases below ${profile ? `"${profile.name}"` : 'its quality profile'}, so it now takes the best of those. A better copy still replaces it when one turns up${ctx.settings.get('downloading').upgrades && profile?.upgradesAllowed !== false ? '' : ', once upgrades are turned on'}.`,
        at: r.at!,
        link: r.kind === 'movie' ? `/movie/${r.tmdbId}` : `/tv/${r.tmdbId}`,
        posterPath: r.posterPath ?? null,
        monitoredId: r.id,
        kind: r.kind,
        tmdbId: r.tmdbId,
        actions: ['undo_lower'],
      }),
    );
  }

  // ---- Downloads: held for a yes, failed or stalled ----
  const titleOf = new Map(
    ctx.db
      .select({ id: monitored.id, kind: monitored.kind, tmdbId: monitored.tmdbId, title: monitored.title, posterPath: media.posterPath })
      .from(monitored)
      .leftJoin(media, and(eq(media.kind, monitored.kind), eq(media.tmdbId, monitored.tmdbId)))
      .all()
      .map((r) => [r.id, r]),
  );
  const recent = ctx.db
    .select()
    .from(downloads)
    .where(sql`${downloads.status} = 'held' or (${downloads.status} = 'failed' and ${downloads.addedAt} >= ${Date.now() - 14 * DAY})`)
    .orderBy(desc(downloads.addedAt))
    .all();
  // A failure only matters until something newer for the same title is on its way or in.
  const newer = ctx.db
    .select({ monitoredId: downloads.monitoredId, addedAt: downloads.addedAt, episodes: downloads.episodes })
    .from(downloads)
    .where(and(isNotNull(downloads.monitoredId), inArray(downloads.status, ['queued', 'downloading', 'paused', 'completed', 'importing', 'imported'])))
    .all();
  const failedSeen = new Set<string>();
  for (const d of recent) {
    const t = d.monitoredId ? titleOf.get(d.monitoredId) : undefined;
    const eps = d.episodes ? (JSON.parse(d.episodes) as { season: number; episodes: number[] }) : null;
    const scope = eps ? episodeList(eps.episodes.map((e) => ({ season: eps.season, episode: e }))) : null;
    const common = {
      title: t?.title ?? d.title,
      scope,
      at: d.addedAt,
      link: t ? (t.kind === 'movie' ? `/movie/${t.tmdbId}` : `/tv/${t.tmdbId}`) : '/downloads',
      posterPath: t?.posterPath ?? null,
      monitoredId: d.monitoredId,
      kind: t?.kind ?? null,
      tmdbId: t?.tmdbId ?? null,
      episodes: eps ? eps.episodes.map((e) => ({ season: eps.season, episode: e })) : null,
      downloadId: d.id,
      fingerprint: `${d.id}`,
    };
    if (d.status === 'held') {
      out.push(
        blank({
          ...common,
          key: `held:${d.id}`,
          type: 'held',
          severity: 'action',
          message: `${d.warning ?? 'Over the size limit.'} It waits for you before it's sent to the download client: ${d.title}.`,
          actions: ['confirm', 'remove'],
        }),
      );
      continue;
    }
    if (d.monitoredId) {
      // One notice per title and episode set: older failures of the same thing are already said.
      const sig = `${d.monitoredId}:${d.episodes ?? ''}`;
      if (failedSeen.has(sig)) continue;
      failedSeen.add(sig);
      const overlaps = (other: string | null) => {
        if (!eps || !other) return true;
        const o = JSON.parse(other) as { season: number; episodes: number[] };
        return o.season === eps.season && o.episodes.some((e) => eps.episodes.includes(e));
      };
      if (newer.some((n) => n.monitoredId === d.monitoredId && n.addedAt > d.addedAt && overlaps(n.episodes))) continue;
      // Nothing left to get: it came in another way (Plex, a manual import).
      if (t && eps && !eps.episodes.some((e) => missingKeys.get(d.monitoredId!)?.has(`${eps.season}:${e}`))) continue;
      if (t && !eps && t.kind === 'movie' && !movieInfo.has(d.monitoredId)) continue;
    }
    // The season-gap notice leaves these episodes to this one.
    if (d.monitoredId && eps) for (const e of eps.episodes) explained.add(`${d.monitoredId}:${eps.season}:${e}`);
    const stalled = (d.error ?? '').startsWith('Stalled');
    const canRetryImport = Boolean(d.monitoredId && d.clientId && d.downloadId && d.completedAt);
    out.push(
      blank({
        ...common,
        key: `failed:${d.id}`,
        type: stalled ? 'stalled' : 'failed',
        severity: 'warning',
        message: `${stalled ? 'Stalled and given up on' : 'Failed'}: ${d.title}${d.error && !stalled ? `. ${d.error}` : d.error ? ` (${d.error.replace(/^Stalled:\s*/, '')})` : ''}.`,
        actions: [...(canRetryImport ? (['retry_import'] as const) : []), ...(d.monitoredId ? (['search'] as const) : []), 'remove'],
      }),
    );
  }

  // ---- Downloaded episodes that matched nothing known, waiting for review ----
  const review = reviewDir(ctx);
  if (review && fs.existsSync(review)) {
    const files = findVideos(review);
    if (files.length) {
      const newest = Math.max(...files.map((f) => fs.statSync(f).mtimeMs));
      out.push(
        blank({
          key: 'review',
          fingerprint: `${files.length}:${Math.round(newest)}`,
          type: 'review',
          severity: 'action',
          title: `${files.length} downloaded file${files.length === 1 ? '' : 's'} to review`,
          message: `${files.length === 1 ? "It didn't" : "They didn't"} match an episode Cinemask knows of. Say which episode ${files.length === 1 ? 'it is' : 'each one is'} on Downloads → Import.`,
          at: Math.round(newest),
          link: '/downloads?tab=import',
          actions: ['review'],
        }),
      );
    }
  }

  // ---- Seasons with gaps: some episodes in, some missing, not yet explained by a search ----
  const day = localDay();
  const aired = ctx.db
    .select({ monitoredId: monitoredEpisodes.monitoredId, season: monitoredEpisodes.season, n: sql<number>`count(*)` })
    .from(monitoredEpisodes)
    .innerJoin(monitored, eq(monitored.id, monitoredEpisodes.monitoredId))
    .where(and(eq(monitored.monitored, true), eq(monitoredEpisodes.monitored, true), lte(monitoredEpisodes.airDate, day)))
    .groupBy(monitoredEpisodes.monitoredId, monitoredEpisodes.season)
    .all();
  const airedBy = new Map(aired.map((a) => [`${a.monitoredId}:${a.season}`, a.n]));
  for (const s of missing.shows) {
    const bySeason = new Map<number, { season: number; episode: number }[]>();
    for (const e of s.episodes) bySeason.set(e.season, [...(bySeason.get(e.season) ?? []), e]);
    for (const [season, eps] of bySeason) {
      const total = airedBy.get(`${s.id}:${season}`) ?? eps.length;
      if (eps.length >= total) continue; // nothing of this season is in yet: that's just missing, not a gap
      const open = eps.filter((e) => !explained.has(`${s.id}:${e.season}:${e.episode}`) && !busy.get(s.id)?.has(`${e.season}:${e.episode}`));
      if (!open.length) continue;
      out.push(
        blank({
          key: `partial_season:${s.id}:${season}`,
          fingerprint: open.map((e) => e.episode).sort((a, b) => a - b).join(','),
          type: 'partial_season',
          severity: 'info',
          title: s.title,
          scope: season === 0 ? 'Specials' : `Season ${season}`,
          message: `${total - eps.length} of ${total} aired episodes are in. Still missing: ${episodeList(open)}.`,
          at: Date.now(),
          link: `/tv/${s.tmdbId}`,
          posterPath: s.posterPath,
          monitoredId: s.id,
          kind: 'show',
          tmdbId: s.tmdbId,
          episodes: open.map((e) => ({ season: e.season, episode: e.episode })),
          actions: ['search'],
        }),
      );
    }
  }

  // ---- Collections with some movies in and some missing ----
  const items = ctx.db.select().from(collectionItems).where(eq(collectionItems.kind, 'movie')).all();
  const byCollection = new Map<number, typeof items>();
  for (const i of items) byCollection.set(i.collectionId, [...(byCollection.get(i.collectionId) ?? []), i]);
  const monitoredMovies = new Map(
    ctx.db
      .select({ tmdbId: monitored.tmdbId, filePath: monitored.filePath, monitored: monitored.monitored })
      .from(monitored)
      .where(eq(monitored.kind, 'movie'))
      .all()
      .map((m) => [m.tmdbId, m]),
  );
  const avail = availabilityFor(ctx, 'movie', items);
  const names = new Map(ctx.db.select({ id: collections.id, name: collections.name, poster: collections.poster }).from(collections).all().map((c) => [c.id, c]));
  for (const [id, list] of byCollection) {
    const c = names.get(id);
    if (!c || list.length < 2) continue;
    const have = list.filter((i) => avail.get(i.tmdbId)?.status === 'on_server' || monitoredMovies.get(i.tmdbId)?.filePath);
    const gaps = list.filter((i) => avail.get(i.tmdbId)?.status === 'not_on_server' && !monitoredMovies.get(i.tmdbId)?.filePath);
    if (!have.length || !gaps.length) continue;
    const unmonitored = gaps.filter((i) => !monitoredMovies.get(i.tmdbId)?.monitored);
    const named = gaps.slice(0, 3).map((i) => `${i.title}${i.year ? ` (${i.year})` : ''}`).join(', ') + (gaps.length > 3 ? ` and ${gaps.length - 3} more` : '');
    out.push(
      blank({
        key: `collection_gap:${id}`,
        fingerprint: gaps.map((g) => g.tmdbId).sort((a, b) => a - b).join(','),
        type: 'collection_gap',
        severity: 'info',
        title: c.name,
        scope: `${have.length} of ${list.length} movies`,
        message: `Missing ${named}.${unmonitored.length ? '' : ' Every missing one is monitored, so it comes in once a release is found.'}`,
        at: Date.now(),
        link: `/collections/${id}`,
        posterPath: c.poster ?? gaps[0]?.posterPath ?? null,
        collectionId: id,
        actions: unmonitored.length ? ['get_missing'] : [],
      }),
    );
  }

  // Dismissed notices stay dismissed while their fingerprint is the same.
  const dismissed = new Map(ctx.db.select().from(noticeDismissals).all().map((d) => [d.key, d.fingerprint]));
  for (const n of out) n.dismissed = dismissed.get(n.key) === n.fingerprint;

  return out.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || b.at - a.at);
}
