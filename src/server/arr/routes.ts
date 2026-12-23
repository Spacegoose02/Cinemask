import { and, asc, desc, eq, gte, inArray, isNotNull, or } from 'drizzle-orm';
import { requestApproved, requestDeclined } from '../notify/events.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/log.js';
import { hasRole } from '../auth/guard.js';
import { SERIES_TYPES, DOWNLOAD_CLIENT_TYPES, downloadClients, downloads, indexers, MEDIA_KINDS, monitored, monitoredEpisodes, qualityProfiles, customFormats, requestFollowers, requests, users, type DownloadClientType } from '../db/schema.js';
import { quotaFor, requestProgress, streamingFor } from '../requests/rules.js';
import { approveRequest, openSeasons, submitRequest } from '../requests/submit.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors.js';
import { parse, queryBool } from '../lib/validate.js';
import { refreshMetadata } from '../library/service.js';
import { upstream } from '../library/routes.js';
import { bingeBanditFolders } from './bingebandit-folders.js';
import { CLIENT_PROTOCOL, createClient } from './clients.js';
import { startLinkDownload } from './direct.js';
import { listProwlarrIndexers, testIndexer } from './indexers.js';
import { excludeFromAutoMonitor, monitorTitle, seasonMonitored, refreshEpisodes, upgradeCandidates, wantedTarget } from './monitor.js';
import { defaultProfileId, getProfile, listProfiles } from './profiles.js';
import { parseRelease } from './parser.js';
import { QUALITY_IDS } from './quality.js';
import { formatBody, getFormat, listFormats, PRESETS } from './formats.js';
import { applyGuideProfile, forgetGuideCache, formatsFor, loadGuide, syncLinkedProfiles } from './trash.js';
import { autoSearch, confirmHeld, defaultMaxSize, explainedSearch, grab, MANUAL_TYPES, manualSearch, maxSizeFor, rememberedManual, rememberedRelease, searchMonitored, upgradeSearch } from './search.js';
import { openSecret, sealSecret } from './secrets.js';
import { failDownload, liveStats, refreshMediaServers } from './tracker.js';
import { BULK_MAX, bulkImportStatus, deleteImportable, importFolders, listImportable, manualImportStatus, startBulkImport, startManualImport } from './manual.js';
import { SWEEP_WAIT, sweepDownloads, sweepStatus } from './sweep.js';
import { assertRoot, linkDestinations, listRoots } from './roots.js';
import { bulkSearchRunning, missingTitles, searchAllMissing } from './rss.js';
import { sanitizeSegment } from './naming.js';
import { moveToRoot, scanFolder, titleOnDisk } from '../files/service.js';
import { missingOverview, monitoredOverview } from './overview.js';
import { recordOutcome } from '../notices/outcomes.js';

/** How a promise settled, or null if it is still going after `ms` (0 doesn't wait at all). */
function settledWithin<T>(p: Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false; error: Error } | null> {
  if (ms <= 0) return Promise.resolve(null);
  return Promise.race([
    p.then(
      (value) => ({ ok: true as const, value }),
      (err: unknown) => ({ ok: false as const, error: err as Error }),
    ),
    new Promise<null>((r) => setTimeout(() => r(null), ms).unref()),
  ]);
}

const idParam = z.object({ id: z.coerce.number().int().positive() });
const kind = z.enum(MEDIA_KINDS);
const seasonsSchema = z.array(z.number().int().min(0).max(500)).max(200).nullable().optional();
const rootIdSchema = z.string().regex(/^[a-z0-9-]{1,40}$/);
/** MB per movie or per episode; null uses the default from settings, 0 means no limit. */
const maxSizeSchema = z.number().int().min(0).max(1_000_000).nullable();

export async function arrRoutes(app: FastifyInstance) {
  const ctx = app.ctx;
  const db = () => ctx.db;

  // ---------------- Requests ----------------
  /** Request ids a user follows ("me too"). */
  const followedBy = (userId: number) => db().select({ id: requestFollowers.requestId }).from(requestFollowers).where(eq(requestFollowers.userId, userId)).all().map((f) => f.id);

  app.get('/api/requests', { config: { access: 'user' } }, async (req) => {
    const q = parse(z.object({ status: z.enum(['pending', 'approved', 'declined', 'available', 'all']).default('all'), mine: queryBool(false) }), req.query);
    // Users only ever see their own requests and the ones they follow; managers see everyone's.
    const onlyMine = q.mine || !hasRole(req.user!.role, 'manager');
    const following = followedBy(req.user!.id);
    const rows = db()
      .select()
      .from(requests)
      .where(
        and(
          q.status === 'all' ? undefined : eq(requests.status, q.status),
          onlyMine ? or(eq(requests.requestedBy, req.user!.id), following.length ? inArray(requests.id, following) : undefined) : undefined,
        ),
      )
      .orderBy(desc(requests.createdAt))
      .limit(500)
      .all();
    const ids = rows.map((r) => r.id);
    const followers = new Map<number, number>();
    if (ids.length) for (const f of db().select().from(requestFollowers).where(inArray(requestFollowers.requestId, ids)).all()) followers.set(f.requestId, (followers.get(f.requestId) ?? 0) + 1);
    return rows.map((r) => ({ ...r, followers: followers.get(r.id) ?? 0, following: following.includes(r.id), progress: requestProgress(ctx, r) }));
  });

  app.get('/api/requests/count', { config: { access: 'manager' } }, async () => ({ pending: db().select().from(requests).where(eq(requests.status, 'pending')).all().length }));

  /** Titles with a waiting or approved request, as "kind:tmdbId", so title cards can show "Requested" without a lookup each.
   *  Any signed-in user can already see this per title on its page; no names or notes are included. */
  app.get('/api/requests/open', { config: { access: 'user' } }, async () => ({
    titles: [
      ...new Set(
        db()
          .select({ kind: requests.kind, tmdbId: requests.tmdbId })
          .from(requests)
          .where(and(eq(requests.upgrade, false), inArray(requests.status, ['pending', 'approved'])))
          .all()
          .map((r) => `${r.kind}:${r.tmdbId}`),
      ),
    ],
  }));

  /** The signed-in user's request allowance, and whether they may ask for 4K. */
  app.get('/api/requests/quota', { config: { access: 'user' } }, async (req) => {
    const me = db().select().from(users).where(eq(users.id, req.user!.id)).get();
    return { ...(await quotaFor(ctx, req.user!)), canRequest4k: hasRole(req.user!.role, 'manager') || Boolean(me?.canRequest4k) };
  });

  /** Subscription services the title streams on, so the request button can say "already on Netflix". */
  app.get('/api/requests/streaming/:kind/:tmdbId', { config: { access: 'user' } }, async (req) => {
    const p = parse(z.object({ kind, tmdbId: z.coerce.number().int().positive() }), req.params);
    const mode = ctx.settings.get('requests').streaming;
    if (mode === 'off') return { mode, hit: null };
    return { mode, hit: await streamingFor(ctx, p.kind, p.tmdbId) };
  });

  app.post('/api/requests', { config: { access: 'user' } }, async (req) => {
    // rootId only counts for managers, who skip approval; a user's request gets its folder when approved.
    const body = parse(
      z.object({
        kind,
        tmdbId: z.number().int().positive(),
        seasons: seasonsSchema,
        rootId: rootIdSchema.optional(),
        fourK: z.boolean().default(false),
        note: z.string().trim().max(300).optional(),
        /** A better copy of something already on the server, under profileId (or the title's own profile). */
        upgrade: z.boolean().default(false),
        /** The quality wanted. Left out: the default profile (or the 4K one), or the manager's pick on approval. */
        profileId: z.number().int().positive().optional(),
      }),
      req.body,
    );
    return submitRequest(ctx, req.user!, body, req);
  });

  app.post('/api/requests/:id/approve', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { profileId, rootId } = parse(z.object({ profileId: z.number().int().positive().optional(), rootId: rootIdSchema.optional() }), req.body ?? {});
    const r = db().select().from(requests).where(eq(requests.id, id)).get();
    if (!r) throw notFound('Request not found');
    if (r.status !== 'pending') throw conflict(`Request is already ${r.status}`);
    await approveRequest(ctx, id, profileId, req.user!.username, req.user!.id, rootId);
    audit(db(), req, 'request.approved', { target: r.title });
    return db().select().from(requests).where(eq(requests.id, id)).get();
  });

  app.post('/api/requests/:id/decline', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { reason } = parse(z.object({ reason: z.string().trim().max(500).optional() }), req.body ?? {});
    const r = db().select().from(requests).where(eq(requests.id, id)).get();
    if (!r) throw notFound('Request not found');
    if (r.status !== 'pending') throw conflict(`Request is already ${r.status}`);
    db().update(requests).set({ status: 'declined', reason: reason ?? null, decidedByName: req.user!.username, decidedAt: Date.now() }).where(eq(requests.id, id)).run();
    audit(db(), req, 'request.declined', { target: r.title });
    requestDeclined(ctx, r, req.user!.displayName || req.user!.username, reason ?? null);
    return { ok: true };
  });

  /** Stop following someone else's request. */
  app.delete('/api/requests/:id/follow', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    db().delete(requestFollowers).where(and(eq(requestFollowers.requestId, id), eq(requestFollowers.userId, req.user!.id))).run();
    return { ok: true };
  });

  app.delete('/api/requests/:id', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const r = db().select().from(requests).where(eq(requests.id, id)).get();
    if (!r) throw notFound('Request not found');
    const isManager = hasRole(req.user!.role, 'manager');
    if (!isManager && (r.requestedBy !== req.user!.id || r.status !== 'pending')) throw forbidden('You can only cancel your own pending requests');
    db().delete(requests).where(eq(requests.id, id)).run();
    audit(db(), req, 'request.deleted', { target: r.title });
    return { ok: true };
  });

  // ---------------- Monitored titles ----------------
  const getMonitored = (id: number) => {
    const r = db().select().from(monitored).where(eq(monitored.id, id)).get();
    if (!r) throw notFound('Not monitored');
    return r;
  };

  const monitoredView = (row: typeof monitored.$inferSelect) => {
    const target = wantedTarget(ctx, row);
    const eps = row.kind === 'show' ? db().select().from(monitoredEpisodes).where(eq(monitoredEpisodes.monitoredId, row.id)).orderBy(asc(monitoredEpisodes.season), asc(monitoredEpisodes.episode)).all() : [];
    return {
      ...row,
      seasons: row.seasons ? (JSON.parse(row.seasons) as number[]) : null,
      profile: getProfile(ctx, row.profileId),
      wanted: target ? (target.kind === 'movie' ? 1 : target.episodes!.length) : 0,
      // The size limit from settings, in MB, so the page can show what "larger files" doubles.
      defaultMaxSizeMb: Math.round((defaultMaxSize(ctx, row) ?? 0) / 1024 ** 2) || null,
      episodes: eps,
    };
  };

  /** Root folders titles can live in, and where a link download can be delivered. */
  app.get('/api/root-folders', { config: { access: 'manager' } }, async () => ({
    roots: listRoots(ctx).map((r) => ({ id: r.id, name: r.name, kind: r.kind, path: r.path })),
    destinations: linkDestinations(ctx).map((d) => ({ key: d.key, name: d.name, path: d.path })),
  }));

  /** BingeBandit's library folders as Cinemask sees them, for Settings → Media management to add as root folders. */
  app.get('/api/root-folders/bingebandit', { config: { access: 'admin' } }, async () => ({ folders: await bingeBanditFolders(ctx) }));

  app.get('/api/monitored', { config: { access: 'manager' } }, async (req) => {
    const q = parse(z.object({ kind: kind.optional() }), req.query);
    return db()
      .select()
      .from(monitored)
      .where(q.kind ? eq(monitored.kind, q.kind) : undefined)
      .orderBy(asc(monitored.title))
      .all()
      .map((r) => ({ ...monitoredView(r), episodes: undefined }));
  });

  /** Everything followed, with whether it is monitored and what's missing, for the Monitored page. */
  app.get('/api/monitored/overview', { config: { access: 'manager' } }, async () => monitoredOverview(ctx));

  /** Wanted → Missing: aired monitored episodes and released monitored movies with no file anywhere. */
  app.get('/api/monitored/missing', { config: { access: 'manager' } }, async () => missingOverview(ctx));

  app.get('/api/monitored/lookup/:kind/:tmdbId', { config: { access: 'user' } }, async (req) => {
    const p = parse(z.object({ kind, tmdbId: z.coerce.number().int().positive() }), req.params);
    const row = db().select().from(monitored).where(and(eq(monitored.kind, p.kind), eq(monitored.tmdbId, p.tmdbId))).get();
    // The newest request, declined ones too so the person who asked can see why.
    const request = db().select().from(requests).where(and(eq(requests.kind, p.kind), eq(requests.tmdbId, p.tmdbId))).orderBy(desc(requests.createdAt)).get();
    const openAll = db()
      .select()
      .from(requests)
      .where(and(eq(requests.kind, p.kind), eq(requests.tmdbId, p.tmdbId), inArray(requests.status, ['pending', 'approved'])))
      .all();
    const open = openAll.filter((r) => !r.upgrade);
    const upgrade = openAll.find((r) => r.upgrade);
    const manager = hasRole(req.user!.role, 'manager');
    // Where it is on disk, for managers: its folder, or one found in the media folders.
    const disk = manager ? titleOnDisk(ctx, p.kind, p.tmdbId) : null;
    const folder = manager ? (disk?.path ?? null) : undefined;
    // The root folder it's in on disk, for the Move button.
    const folderRoot = manager && disk ? (disk.rootId ?? 'default') : undefined;
    return { monitored: row && manager ? monitoredView(row) : row ? { id: row.id, monitored: row.monitored } : null, request: request ?? null, openRequest: open.length ? { seasons: openSeasons(open) } : null,
      // An upgrade someone asked for and that isn't done yet, so the button can say so.
      openUpgrade: upgrade ? { status: upgrade.status, requestedByName: upgrade.requestedByName, mine: upgrade.requestedBy === req.user!.id } : null,
      folder,
      folderRoot,
    };
  });

  app.post('/api/monitored', { config: { access: 'manager' } }, async (req) => {
    const body = parse(
      z.object({
        kind,
        tmdbId: z.number().int().positive(),
        profileId: z.number().int().positive().optional(),
        seasons: seasonsSchema,
        search: z.boolean().default(true),
        rootId: rootIdSchema.optional(),
        maxSizeMb: maxSizeSchema.optional(),
      }),
      req.body,
    );
    const profileId = body.profileId ?? defaultProfileId(ctx, body.kind);
    if (!getProfile(ctx, profileId)) throw badRequest('Unknown quality profile');
    try {
      assertRoot(ctx, body.kind, body.rootId);
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    const row = await monitorTitle(ctx, { kind: body.kind, tmdbId: body.tmdbId, profileId, seasons: body.seasons, addedBy: req.user!.id, rootId: body.rootId, maxSizeMb: body.maxSizeMb });
    audit(db(), req, 'monitored.added', { target: row.title });
    if (body.search) void autoSearch(ctx, row).catch((err) => app.log.warn({ err }, 'Search failed'));
    return monitoredView(row);
  });

  app.patch('/api/monitored/:id', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({
        profileId: z.number().int().positive().optional(),
        monitored: z.boolean().optional(),
        seasons: seasonsSchema,
        rootId: rootIdSchema.optional(),
        maxSizeMb: maxSizeSchema.optional(),
        largerFiles: z.boolean().optional(),
        /** Let searches raise this title's size limit by themselves (Settings → Media management). */
        autoSize: z.boolean().optional(),
        /** Let searches take the best release below the profile when nothing better turns up (Settings → Media management). */
        autoQuality: z.boolean().optional(),
        /** Take the best release below the profile now (true), or stop (false). */
        lowerQuality: z.boolean().optional(),
        seriesType: z.enum(SERIES_TYPES).optional(),
        keep: z.boolean().optional(),
      }),
      req.body,
    );
    const before = getMonitored(id);
    if (body.seriesType && before.kind !== 'show') throw badRequest('Only shows have a series type');
    if (body.profileId && !getProfile(ctx, body.profileId)) throw badRequest('Unknown quality profile');
    if (body.rootId !== undefined && body.rootId !== (before.rootId ?? 'default')) {
      let moved;
      try {
        assertRoot(ctx, before.kind, body.rootId);
        moved = moveToRoot(ctx, before, body.rootId);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      // Files went to another root folder: log it like any move, and have Plex/Jellyfin pick it up now.
      if (moved.path && moved.path !== before.path) {
        audit(db(), req, 'files.moved', { target: before.title, details: { from: before.path, to: moved.path, rootId: body.rootId } });
        void refreshMediaServers(ctx);
      }
    }
    const changes = {
      ...(body.profileId ? { profileId: body.profileId } : {}),
      // A profile picked by hand starts the count of low-quality searches again.
      ...(body.profileId && body.profileId !== before.profileId ? { lowerQualityAt: null, lowQualityStrikes: 0, lowQualitySince: null } : {}),
      ...(body.monitored !== undefined ? { monitored: body.monitored } : {}),
      ...(body.seasons !== undefined ? { seasons: body.seasons ? JSON.stringify(body.seasons) : null } : {}),
      // A limit set by hand replaces one raised automatically, and starts the count again.
      ...(body.maxSizeMb !== undefined ? { maxSizeMb: body.maxSizeMb } : {}),
      ...(body.maxSizeMb !== undefined && body.maxSizeMb !== before.maxSizeMb ? { sizeRaisedAt: null, sizeRaisedFrom: null, oversizeStrikes: 0 } : {}),
      ...(body.largerFiles !== undefined ? { largerFiles: body.largerFiles } : {}),
      ...(body.autoSize !== undefined ? { autoSize: body.autoSize, oversizeStrikes: 0 } : {}),
      ...(body.autoQuality !== undefined ? { autoQuality: body.autoQuality, lowQualityStrikes: 0, lowQualitySince: null, ...(body.autoQuality ? {} : { lowerQualityAt: null }) } : {}),
      ...(body.lowerQuality !== undefined ? { lowerQualityAt: body.lowerQuality ? (before.lowerQualityAt ?? Date.now()) : null, lowQualityStrikes: 0, lowQualitySince: null } : {}),
      ...(body.seriesType ? { seriesType: body.seriesType } : {}),
      ...(body.keep !== undefined ? { keep: body.keep } : {}),
    };
    if (Object.keys(changes).length) db().update(monitored).set(changes).where(eq(monitored.id, id)).run();
    if (body.seasons !== undefined && before.kind === 'show') {
      for (const e of db().select().from(monitoredEpisodes).where(eq(monitoredEpisodes.monitoredId, id)).all()) {
        db().update(monitoredEpisodes).set({ monitored: seasonMonitored(body.seasons ?? null, e.season) }).where(eq(monitoredEpisodes.id, e.id)).run();
      }
    }
    const after = getMonitored(id);
    audit(db(), req, 'monitored.updated', { target: after.title, details: body });
    // A new profile can make existing files eligible for an upgrade; the UI asks before searching.
    const upgrades = body.profileId && body.profileId !== before.profileId ? upgradeCandidates(ctx, after) : 0;
    return { ...monitoredView(after), upgradeCandidates: upgrades };
  });

  app.delete('/api/monitored/:id', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const row = getMonitored(id);
    db().delete(monitored).where(eq(monitored.id, id)).run();
    excludeFromAutoMonitor(ctx, row.kind, row.tmdbId);
    audit(db(), req, 'monitored.removed', { target: row.title });
    return { ok: true };
  });

  /** Whether a monitored title has anything on disk: a folder, a movie file or an episode file. */
  const hasFiles = (r: typeof monitored.$inferSelect) =>
    Boolean(r.path || r.filePath || db().select({ id: monitoredEpisodes.id }).from(monitoredEpisodes).where(and(eq(monitoredEpisodes.monitoredId, r.id), isNotNull(monitoredEpisodes.filePath))).get());

  /** Points a monitored title at a different TMDB entry (it was matched to the wrong one), keeping its files. */
  app.post('/api/monitored/:id/match', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { tmdbId } = parse(z.object({ tmdbId: z.number().int().positive() }), req.body);
    const row = getMonitored(id);
    if (tmdbId === row.tmdbId) return monitoredView(row);
    // Another row already on that TMDB entry: one with nothing on disk (added by a request, a list or
    // library sync) is folded into this one; one with files is a real duplicate and stays put.
    const other = db().select().from(monitored).where(and(eq(monitored.kind, row.kind), eq(monitored.tmdbId, tmdbId))).get();
    if (other && hasFiles(other)) throw conflict(`${other.title}${other.year ? ` (${other.year})` : ''} is already monitored with its own files. Fix or remove that one first.`);
    const meta = await upstream(() => refreshMetadata(ctx, row.kind, tmdbId));
    if (!meta) throw notFound(`No ${row.kind === 'movie' ? 'movie' : 'show'} with that TMDB id`);
    if (other) {
      db().update(requests).set({ monitoredId: id }).where(eq(requests.monitoredId, other.id)).run();
      db().update(downloads).set({ monitoredId: id }).where(eq(downloads.monitoredId, other.id)).run();
      db().delete(monitored).where(eq(monitored.id, other.id)).run();
    }
    const next = db().update(monitored).set({ tmdbId, title: meta.title, year: meta.year }).where(eq(monitored.id, id)).returning().get();
    if (next.kind === 'show') {
      // The episode list belongs to the old show; rebuild it and link the files on disk again.
      db().delete(monitoredEpisodes).where(eq(monitoredEpisodes.monitoredId, id)).run();
      await refreshEpisodes(ctx, next, true);
      if (next.path) scanFolder(ctx, next);
    }
    db().update(requests).set({ tmdbId, title: meta.title, year: meta.year, posterPath: meta.posterPath }).where(eq(requests.monitoredId, id)).run();
    audit(db(), req, 'monitored.matched', { target: `${row.title} → ${meta.title}`, details: { from: row.tmdbId, to: tmdbId, ...(other ? { merged: other.id } : {}) } });
    return monitoredView(getMonitored(id));
  });

  /** Search all missing movies or shows: runs in the background, one title at a time. */
  app.post('/api/monitored/search-missing', { config: { access: 'manager' } }, async (req) => {
    const body = parse(z.object({ kind }), req.body);
    if (bulkSearchRunning(body.kind)) throw conflict(`Already searching for missing ${body.kind === 'movie' ? 'movies' : 'episodes'}`);
    const rows = missingTitles(ctx, body.kind);
    audit(db(), req, 'monitored.searched_missing', { details: { kind: body.kind, titles: rows.length } });
    if (rows.length) void searchAllMissing(ctx, body.kind, rows).catch((err) => app.log.warn({ err }, 'Search all missing failed'));
    return { titles: rows.length };
  });

  app.post('/api/monitored/:id/search', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(
      z.object({ season: z.number().int().min(0).optional(), episode: z.number().int().min(0).optional(), missingOnly: z.boolean().optional(), allowOversize: z.boolean().optional() }),
      req.body ?? {},
    );
    const { allowOversize, ...f } = body;
    const row = getMonitored(id);
    // "Grab anyway" from the notification center: a release over the size limit is sent with its warning.
    const { grabbed, message, errors } = await explainedSearch(ctx, { ...row, monitored: true }, f, allowOversize ? { userId: req.user!.id, allowOversize: true } : undefined);
    audit(db(), req, allowOversize ? 'monitored.grabbed_oversize' : 'monitored.searched', { target: row.title, details: { grabbed, ...f } });
    return { grabbed, message, errors };
  });

  /**
   * Upgrade: grabs a better release under the title's profile (or the one given, which becomes the
   * title's profile) and replaces the file on disk when it's imported. Managers only: users ask
   * through POST /api/requests with upgrade: true.
   */
  app.post('/api/monitored/:id/upgrade', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const f = parse(z.object({ season: z.number().int().min(0).optional(), episode: z.number().int().min(0).optional(), profileId: z.number().int().positive().optional() }), req.body ?? {});
    let row = getMonitored(id);
    if (f.episode !== undefined && f.season === undefined) throw badRequest('Pick the season too');
    if (f.profileId !== undefined && f.profileId !== row.profileId) {
      if (!getProfile(ctx, f.profileId)) throw badRequest('Unknown quality profile');
      row = db().update(monitored).set({ profileId: f.profileId }).where(eq(monitored.id, id)).returning().get();
    }
    const { grabbed, message, errors } = await upgradeSearch(ctx, row, { season: f.season, episode: f.episode }, req.user!.id);
    // Upgrade requests for this title are answered by this, the way a download answers a request.
    if (grabbed) {
      const pending = db().select().from(requests).where(and(eq(requests.monitoredId, id), eq(requests.upgrade, true), eq(requests.status, 'pending'))).all();
      const byTitle = db().select().from(requests).where(and(eq(requests.kind, row.kind), eq(requests.tmdbId, row.tmdbId), eq(requests.upgrade, true), eq(requests.status, 'pending'))).all();
      for (const r of [...new Map([...pending, ...byTitle].map((x) => [x.id, x])).values()]) {
        db().update(requests).set({ status: 'approved', decidedByName: req.user!.username, decidedAt: Date.now(), monitoredId: id }).where(eq(requests.id, r.id)).run();
        if (r.requestedBy !== req.user!.id) requestApproved(ctx, r, req.user!.username);
      }
    }
    audit(db(), req, 'monitored.upgraded', { target: row.title, details: { grabbed, profileId: row.profileId, season: f.season, episode: f.episode } });
    return { grabbed, message, errors };
  });

  /**
   * What's happening to a title's downloads, for the status shown next to its episodes: everything
   * still in progress, and failures from the last week.
   */
  app.get('/api/monitored/:id/activity', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    getMonitored(id);
    const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const rows = db()
      .select({ id: downloads.id, title: downloads.title, status: downloads.status, progress: downloads.progress, episodes: downloads.episodes, error: downloads.error, addedAt: downloads.addedAt })
      .from(downloads)
      .where(and(eq(downloads.monitoredId, id), or(inArray(downloads.status, ['held', 'queued', 'downloading', 'paused', 'completed', 'importing']), and(eq(downloads.status, 'failed'), gte(downloads.addedAt, since)))))
      .orderBy(desc(downloads.addedAt))
      .all();
    return rows.map((d) => ({ ...d, episodes: d.episodes ? (JSON.parse(d.episodes) as { season: number; episodes: number[] }) : null, eta: liveStats.get(d.id)?.eta ?? null }));
  });

  /** Manual (interactive) search: every release found, with why each would or wouldn't be grabbed. */
  app.get('/api/monitored/:id/releases', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const f = parse(z.object({ season: z.coerce.number().int().min(0).optional(), episode: z.coerce.number().int().min(0).optional() }), req.query);
    const row = getMonitored(id);
    const { decisions, errors } = await searchMonitored(ctx, row, f);
    // What it found for episodes still wanted counts like an automatic search on the Notifications page
    // (too big, all rejected, nothing found), so a manual look doesn't leave the page saying nothing's wrong.
    const wanted = wantedTarget(ctx, row, f);
    if (wanted && !errors.length) recordOutcome(ctx, row, wanted, decisions, maxSizeFor(ctx, row));
    // Releases already sent for this title, newest first, so the list can mark them where they are.
    const sent = new Map<string, string>();
    for (const d of db().select({ title: downloads.title, status: downloads.status }).from(downloads).where(eq(downloads.monitoredId, id)).orderBy(desc(downloads.addedAt)).all()) {
      if (!sent.has(d.title)) sent.set(d.title, d.status);
    }
    return {
      errors,
      releases: decisions.map((d) => ({
        grabbed: sent.get(d.release.title) ?? null,
        guid: d.release.guid,
        title: d.release.title,
        indexer: d.release.indexer,
        protocol: d.release.protocol,
        size: d.release.size,
        seeders: d.release.seeders,
        publishedAt: d.release.publishedAt,
        quality: d.parsed.quality,
        languages: d.parsed.languages,
        accepted: d.accepted,
        rejections: d.rejections,
        covers: d.covers,
        oversize: d.oversize,
        formatScore: d.formatScore,
        formats: d.formats,
      })),
    };
  });

  app.post('/api/monitored/:id/grab', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { guid } = parse(z.object({ guid: z.string().min(1).max(2000) }), req.body);
    const row = getMonitored(id);
    // Only releases returned by our own indexer search can be grabbed; never an arbitrary URL.
    const hit = rememberedRelease(id, guid);
    if (!hit) throw badRequest('That search result expired. Search again.');
    const { release, covers } = hit;
    const parsed = parseRelease(release.title);
    if (row.kind === 'show' && !covers?.episodes.length) throw badRequest("Can't tell which episodes this release has, so it couldn't be imported");
    try {
      const dlId = await grab(ctx, release, row, { covers, userId: req.user!.id, quality: parsed.quality });
      audit(db(), req, 'release.grabbed', { target: release.title, details: { indexer: release.indexer } });
      return { downloadId: dlId };
    } catch (err) {
      throw new HttpError(502, (err as Error).message, 'upstream');
    }
  });

  // ---------------- Downloads ----------------
  app.get('/api/downloads', { config: { access: 'manager' } }, async (req) => {
    const q = parse(z.object({ history: queryBool(false) }), req.query);
    const active = ['held', 'queued', 'downloading', 'paused', 'completed', 'importing'] as const;
    return db()
      .select()
      .from(downloads)
      .where(q.history ? undefined : inArray(downloads.status, [...active]))
      .orderBy(desc(downloads.addedAt))
      .limit(300)
      .all()
      .map((d) => ({ ...d, sourceUrl: undefined, heldRelease: undefined, speed: liveStats.get(d.id)?.speed ?? null, eta: liveStats.get(d.id)?.eta ?? null }));
  });

  app.get('/api/downloads/count', { config: { access: 'manager' } }, async () => ({
    active: db().select().from(downloads).where(inArray(downloads.status, ['queued', 'downloading', 'paused', 'importing'])).all().length,
  }));

  app.delete('/api/downloads/:id', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const q = parse(z.object({ removeFromClient: queryBool(true), blocklist: queryBool(false) }), req.query);
    const d = db().select().from(downloads).where(eq(downloads.id, id)).get();
    if (!d) throw notFound();
    if (q.removeFromClient && d.clientId && d.downloadId) {
      const c = db().select().from(downloadClients).where(eq(downloadClients.id, d.clientId)).get();
      if (c) {
        await createClient({ type: c.type as DownloadClientType, name: c.name, url: c.url, username: c.username, password: openSecret(ctx, c.password) })
          .remove(d.downloadId, true)
          .catch(() => undefined);
      }
    }
    if (q.blocklist) await failDownload(ctx, id, 'Removed and blocklisted by a manager', true);
    db().update(downloads).set({ status: 'removed' }).where(eq(downloads.id, id)).run();
    audit(db(), req, 'download.removed', { target: d.title, details: q });
    return { ok: true };
  });

  // A download whose import failed goes back to the tracker, which tries the import again on its next poll.
  app.post('/api/downloads/:id/retry-import', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const d = db().select().from(downloads).where(eq(downloads.id, id)).get();
    if (!d) throw notFound();
    if (d.status !== 'failed' || !d.monitoredId || !d.clientId || !d.downloadId) throw badRequest('Only a failed download still in a download client can be imported again');
    db().update(downloads).set({ status: 'completed', error: null, completedAt: Date.now() }).where(eq(downloads.id, id)).run();
    audit(db(), req, 'download.retry_import', { target: d.title });
    return { ok: true };
  });

  // A download held back for being over the size limit, sent on once a manager says so.
  app.post('/api/downloads/:id/confirm', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const d = db().select().from(downloads).where(eq(downloads.id, id)).get();
    if (!d) throw notFound();
    if (d.status !== 'held') throw badRequest('That download is no longer waiting');
    try {
      const downloadId = await confirmHeld(ctx, id, req.user!.id);
      audit(db(), req, 'download.confirmed', { target: d.title, details: { size: d.size, warning: d.warning } });
      return { downloadId };
    } catch (err) {
      throw new HttpError(502, (err as Error).message, 'upstream');
    }
  });

  // A free-text search of every indexer (Prowlarr included), for grabbing something that isn't a monitored title.
  app.get('/api/indexers/search', { config: { access: 'manager', rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const q = parse(z.object({ q: z.string().trim().min(2).max(200), type: z.enum(Object.keys(MANUAL_TYPES) as [keyof typeof MANUAL_TYPES]).default('any') }), req.query);
    const r = await manualSearch(ctx, q.q, q.type);
    return {
      errors: r.errors,
      releases: r.releases.slice(0, 300).map((x) => ({
        guid: x.guid,
        title: x.title,
        size: x.size,
        quality: x.quality,
        protocol: x.protocol,
        indexer: x.indexer,
        seeders: x.seeders,
        peers: x.peers,
        publishedAt: x.publishedAt,
        infoUrl: x.infoUrl && /^https?:\/\//i.test(x.infoUrl) ? x.infoUrl : null,
      })),
    };
  });

  app.post('/api/downloads/release', { config: { access: 'manager' } }, async (req) => {
    const body = parse(
      z.object({ guid: z.string().min(1).max(2000), name: z.string().trim().max(200).nullable().optional(), destination: z.string().max(60).default('downloads') }),
      req.body,
    );
    // Only results from our own search can be grabbed; never an arbitrary URL.
    const release = rememberedManual(body.guid);
    if (!release) throw badRequest('That search result expired. Search again.');
    if (!linkDestinations(ctx).some((d) => d.key === body.destination)) throw badRequest('Unknown destination folder');
    const name = body.name ? sanitizeSegment(body.name) : null;
    if (body.name && !name) throw badRequest('That name has no usable characters');
    try {
      const id = await grab(ctx, release, null, { userId: req.user!.id, quality: parseRelease(release.title).quality, destination: JSON.stringify({ key: body.destination, name }) });
      audit(db(), req, 'release.grabbed', { target: release.title, details: { indexer: release.indexer, destination: body.destination } });
      return { downloadId: id };
    } catch (err) {
      throw new HttpError(502, (err as Error).message, 'upstream');
    }
  });

  // Manual import: files in the downloads or watch folder, matched by hand to a movie or episode.
  app.get('/api/manual-import', { config: { access: 'manager' } }, async () => ({ folders: importFolders(ctx), files: listImportable(ctx) }));

  app.post('/api/manual-import', { config: { access: 'manager' } }, async (req, reply) => {
    const body = parse(
      z.object({
        path: z.string().min(1).max(4000),
        kind,
        tmdbId: z.number().int().positive(),
        season: z.number().int().min(0).max(1000).optional(),
        episodes: z.array(z.number().int().min(0).max(10_000)).min(1).max(50).optional(),
        mode: z.enum(['hardlink', 'copy', 'move']).optional(),
      }),
      req.body,
    );
    let job: Awaited<ReturnType<typeof startManualImport>>;
    try {
      job = await startManualImport(ctx, { ...body, userId: req.user!.id });
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    const details = { kind: body.kind, tmdbId: body.tmdbId, season: body.season, episodes: body.episodes };
    void job.done.then(
      () => {
        audit(db(), req, 'download.manual_import', { target: body.path, details });
        void refreshMediaServers(ctx);
        ctx.live.publish({ topic: 'manual-import', access: 'manager' });
      },
      (err: unknown) => {
        audit(db(), req, 'download.manual_import_failed', { target: body.path, details: { ...details, error: (err as Error).message } });
        ctx.live.publish({ topic: 'manual-import', access: 'manager' });
      },
    );
    // Like Import all matches: answer with the result when the copy is quick, else let the page follow it.
    const done = await settledWithin(job.done, SWEEP_WAIT.ms);
    if (done?.ok) return { running: false, ...done.value };
    if (done) throw badRequest(done.error.message);
    reply.code(202);
    return { running: true, id: job.id };
  });

  app.get('/api/manual-import/status/:id', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const s = manualImportStatus(id);
    if (!s) throw notFound('No import with that id is running or finished recently');
    return s;
  });

  // Import whole show: many files of one show at once, each as the episode its name says. A series
  // takes long to copy, so it always runs in the background and the page follows it through GET.
  app.post('/api/manual-import/bulk', { config: { access: 'manager', rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parse(
      z.object({
        paths: z.array(z.string().min(1).max(4000)).min(1).max(BULK_MAX),
        tmdbId: z.number().int().positive(),
        mode: z.enum(['hardlink', 'copy', 'move']).optional(),
      }),
      req.body,
    );
    let job: Awaited<ReturnType<typeof startBulkImport>>;
    try {
      job = await startBulkImport(ctx, { ...body, userId: req.user!.id });
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    void job.done.then(
      (r) => {
        audit(db(), req, 'download.bulk_import', { target: String(body.tmdbId), details: { files: r.total, imported: r.imported, skipped: r.skipped.length } });
        if (r.imported) void refreshMediaServers(ctx);
        ctx.live.publish({ topic: 'manual-import', access: 'manager' });
      },
      (err: unknown) => {
        audit(db(), req, 'download.bulk_import_failed', { target: String(body.tmdbId), details: { files: body.paths.length, error: (err as Error).message } });
        ctx.live.publish({ topic: 'manual-import', access: 'manager' });
      },
    );
    reply.code(202);
    return { id: job.id, total: bulkImportStatus(job.id)!.total };
  });

  app.get('/api/manual-import/bulk/:id', { config: { access: 'manager' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const s = bulkImportStatus(id);
    if (!s) throw notFound('No import with that id is running or finished recently');
    return s;
  });

  // Imports now what the downloads sweep would every few minutes, without waiting for files to settle.
  // Copying a backlog to another disk can take far longer than a reverse proxy waits (nginx gives up after
  // 60 s with "Gateway Time-out"), so the sweep runs in the background. A quick one still answers with its
  // counts; a long one answers { running: true } and the page follows it through GET until it's done.
  app.post('/api/manual-import/sweep', { config: { access: 'manager', rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req, reply) => {
    const run = sweepDownloads(ctx, { now: true });
    void run.then(
      (r) => {
        audit(db(), req, 'download.sweep', { details: { ...r } });
        ctx.live.publish({ topic: 'manual-import', access: 'manager' });
      },
      (err: unknown) => {
        audit(db(), req, 'download.sweep', { details: { error: (err as Error).message } });
        ctx.live.publish({ topic: 'manual-import', access: 'manager' });
      },
    );
    const done = await settledWithin(run, SWEEP_WAIT.ms);
    if (done?.ok) return { running: false, ...done.value };
    if (done) throw badRequest(done.error.message);
    reply.code(202);
    return { running: true, startedAt: sweepStatus().startedAt };
  });

  app.get('/api/manual-import/sweep', { config: { access: 'manager' } }, async () => sweepStatus());

  app.post('/api/manual-import/delete', { config: { access: 'manager' } }, async (req) => {
    const { path: file } = parse(z.object({ path: z.string().min(1).max(4000) }), req.body);
    try {
      const r = deleteImportable(ctx, file);
      audit(db(), req, 'download.file_deleted', { target: file, details: r });
      return r;
    } catch (err) {
      throw badRequest((err as Error).message);
    }
  });

  // Clears finished, failed and removed downloads from History; nothing in the queue or on disk changes.
  app.delete('/api/downloads/history', { config: { access: 'manager' } }, async (req) => {
    const { only } = parse(z.object({ only: z.enum(['all', 'failed']).default('all') }), req.query);
    const statuses = only === 'failed' ? (['failed', 'removed'] as const) : (['imported', 'failed', 'removed'] as const);
    const n = db().delete(downloads).where(inArray(downloads.status, [...statuses])).run().changes;
    audit(db(), req, 'download.history_cleared', { details: { only, cleared: n } });
    return { cleared: n };
  });

  app.post('/api/downloads/direct', { config: { access: 'manager', rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const body = parse(
      z.object({
        url: z.string().trim().min(1).max(4000).refine((u) => /^(https?:\/\/|magnet:\?)/i.test(u), 'Paste an http(s) link or a magnet link'),
        name: z.string().trim().max(200).nullable().optional(),
        destination: z.string().max(60).nullable().optional(),
      }),
      req.body,
    );
    try {
      const id = await startLinkDownload(ctx, body.url, { name: body.name, destination: body.destination }, req.user!.id);
      audit(db(), req, 'download.direct', { target: /^magnet:/i.test(body.url) ? 'magnet link' : new URL(body.url).host, details: { destination: body.destination ?? 'downloads' } });
      return { id };
    } catch (err) {
      throw badRequest((err as Error).message);
    }
  });

  // ---------------- Quality profiles ----------------
  const profileBody = z.object({
    name: z.string().trim().min(1).max(60),
    qualities: z.array(z.enum(QUALITY_IDS)).min(1),
    cutoff: z.enum(QUALITY_IDS),
    upgradesAllowed: z.boolean().default(true),
    language: z.string().trim().regex(/^(any|multi|[a-z]{2})$/).default('en'),
    formatScores: z.record(z.string().regex(/^\d{1,9}$/), z.number().int().min(-100_000).max(100_000)).default({}),
    minFormatScore: z.number().int().min(-100_000).max(100_000).default(0),
    upgradeUntilFormatScore: z.number().int().min(0).max(100_000).default(0),
  });
  const profileRow = (b: z.output<typeof profileBody>) => {
    // Only scores for formats that exist are kept.
    const known = new Set(listFormats(ctx).map((f) => String(f.id)));
    const scores = Object.fromEntries(Object.entries(b.formatScores).filter(([id, v]) => known.has(id) && v !== 0));
    return { ...b, qualities: JSON.stringify(b.qualities), formatScores: JSON.stringify(scores) };
  };

  app.get('/api/profiles', { config: { access: 'user' } }, async () => listProfiles(ctx));

  /** The profile each kind gets when nobody picks one, so the add dialog can start on it. */
  app.get('/api/profiles/defaults', { config: { access: 'user' } }, async () => ({ movie: defaultProfileId(ctx, 'movie'), show: defaultProfileId(ctx, 'show') }));

  app.post('/api/profiles', { config: { access: 'admin' } }, async (req) => {
    const b = parse(profileBody, req.body);
    if (!b.qualities.includes(b.cutoff)) throw badRequest('The cutoff must be one of the allowed qualities');
    const r = db().insert(qualityProfiles).values({ ...profileRow(b), createdAt: Date.now() }).returning().get();
    audit(db(), req, 'profile.created', { target: b.name });
    return getProfile(ctx, r.id);
  });

  app.put('/api/profiles/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(profileBody, req.body);
    if (!b.qualities.includes(b.cutoff)) throw badRequest('The cutoff must be one of the allowed qualities');
    if (!getProfile(ctx, id)) throw notFound();
    db().update(qualityProfiles).set(profileRow(b)).where(eq(qualityProfiles.id, id)).run();
    audit(db(), req, 'profile.updated', { target: b.name });
    return getProfile(ctx, id);
  });

  app.delete('/api/profiles/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    if (db().select().from(monitored).where(eq(monitored.profileId, id)).get()) throw conflict('Profile is in use by monitored titles');
    db().delete(qualityProfiles).where(eq(qualityProfiles.id, id)).run();
    audit(db(), req, 'profile.deleted', { target: String(id) });
    return { ok: true };
  });

  // ---------------- Custom formats ----------------
  app.get('/api/custom-formats', { config: { access: 'manager' } }, async () => ({
    formats: listFormats(ctx),
    presets: PRESETS.map((p) => ({ name: p.name, score: p.score, about: p.about, added: false })).map((p) => ({ ...p, added: listFormats(ctx).some((f) => f.name.toLowerCase() === p.name.toLowerCase()) })),
  }));

  app.post('/api/custom-formats', { config: { access: 'admin' } }, async (req) => {
    const b = parse(formatBody, req.body);
    if (listFormats(ctx).some((f) => f.name.toLowerCase() === b.name.toLowerCase())) throw conflict('A format with that name already exists');
    const r = db().insert(customFormats).values({ name: b.name, rules: JSON.stringify(b.rules), createdAt: Date.now() }).returning().get();
    audit(db(), req, 'format.created', { target: b.name });
    return getFormat(ctx, r.id);
  });

  app.put('/api/custom-formats/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(formatBody, req.body);
    if (!getFormat(ctx, id)) throw notFound();
    if (listFormats(ctx).some((f) => f.id !== id && f.name.toLowerCase() === b.name.toLowerCase())) throw conflict('A format with that name already exists');
    db().update(customFormats).set({ name: b.name, rules: JSON.stringify(b.rules) }).where(eq(customFormats.id, id)).run();
    audit(db(), req, 'format.updated', { target: b.name });
    return getFormat(ctx, id);
  });

  app.delete('/api/custom-formats/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const f = getFormat(ctx, id);
    if (!f) throw notFound();
    db().delete(customFormats).where(eq(customFormats.id, id)).run();
    // Profiles forget its score.
    for (const p of listProfiles(ctx)) {
      if (!(String(id) in p.formatScores)) continue;
      const rest = Object.fromEntries(Object.entries(p.formatScores).filter(([k]) => k !== String(id)));
      db().update(qualityProfiles).set({ formatScores: JSON.stringify(rest) }).where(eq(qualityProfiles.id, p.id)).run();
    }
    audit(db(), req, 'format.deleted', { target: f.name });
    return { ok: true };
  });

  /**
   * Adds the ready-made formats that aren't there yet and, for the profiles named, sets their
   * suggested scores (only where the profile has no score of its own for that format).
   */
  app.post('/api/custom-formats/presets', { config: { access: 'admin' } }, async (req) => {
    const { names, profileIds } = parse(z.object({ names: z.array(z.string().max(60)).max(50).optional(), profileIds: z.array(z.number().int().positive()).max(50).default([]) }), req.body ?? {});
    const wanted = PRESETS.filter((p) => !names || names.includes(p.name));
    const existing = listFormats(ctx);
    let added = 0;
    const idOf = new Map<string, number>();
    for (const p of wanted) {
      const have = existing.find((f) => f.name.toLowerCase() === p.name.toLowerCase());
      if (have) idOf.set(p.name, have.id);
      else {
        idOf.set(p.name, db().insert(customFormats).values({ name: p.name, rules: JSON.stringify(p.rules), createdAt: Date.now() }).returning().get().id);
        added++;
      }
    }
    for (const pid of profileIds) {
      const prof = getProfile(ctx, pid);
      if (!prof) continue;
      const scores = { ...prof.formatScores };
      for (const p of wanted) {
        const key = String(idOf.get(p.name));
        if (!(key in scores) && p.score !== 0) scores[key] = p.score;
      }
      db().update(qualityProfiles).set({ formatScores: JSON.stringify(scores) }).where(eq(qualityProfiles.id, pid)).run();
    }
    audit(db(), req, 'format.presets', { details: { added, profiles: profileIds.length } });
    return { added, formats: listFormats(ctx) };
  });

  // ---------------- TRaSH Guides ----------------
  /** The guides' HTML descriptions as plain text: line breaks kept, tags dropped, and no angle bracket left over. */
  const plainText = (html: string) =>
    html
      .split(/<br\s*\/?>/i)
      .join('\n')
      .split(/<[^>]*>/)
      .join('')
      .replace(/[<>]/g, '');
  const trashApp = z.enum(['radarr', 'sonarr']);
  /** The guides' quality profiles for movies (Radarr's) or shows (Sonarr's). */
  app.get('/api/trash/:app/profiles', { config: { access: 'admin' } }, async (req) => {
    const { app: which } = parse(z.object({ app: trashApp }), req.params);
    const guide = await upstream(() => loadGuide(which));
    return guide.profiles.map((p) => ({ id: p.trash_id, name: p.name, description: plainText(p.trash_description ?? ''), formats: formatsFor(guide, p).length }));
  });

  /** Makes a profile from a guide profile, or brings an existing profile in line with one and links it for weekly syncs. */
  app.post('/api/trash/apply', { config: { access: 'admin' } }, async (req) => {
    const b = parse(z.object({ app: trashApp, trashId: z.string().regex(/^[a-f0-9]{32}$/), profileId: z.number().int().positive().nullable().default(null) }), req.body);
    if (b.profileId && !getProfile(ctx, b.profileId)) throw notFound('Unknown quality profile');
    const guide = await upstream(() => loadGuide(b.app));
    const result = applyGuideProfile(ctx, b.app, guide, b.trashId, b.profileId);
    audit(db(), req, 'profile.trash_applied', { target: getProfile(ctx, result.profileId)!.name, details: { app: b.app, trashId: b.trashId, formats: result.formats, skipped: result.skipped.length } });
    return { ...result, profile: getProfile(ctx, result.profileId) };
  });

  /** Stops a profile following the guides. It keeps its current settings and formats. */
  app.post('/api/trash/unlink', { config: { access: 'admin' } }, async (req) => {
    const { profileId } = parse(z.object({ profileId: z.number().int().positive() }), req.body);
    if (!getProfile(ctx, profileId)) throw notFound('Unknown quality profile');
    db().update(qualityProfiles).set({ trashApp: null, trashId: null, trashSyncedAt: null }).where(eq(qualityProfiles.id, profileId)).run();
    audit(db(), req, 'profile.trash_unlinked', { target: String(profileId) });
    return getProfile(ctx, profileId);
  });

  /** Syncs every linked profile now, instead of waiting for the weekly run. */
  app.post('/api/trash/sync', { config: { access: 'admin' } }, async (req) => {
    forgetGuideCache();
    const synced = await upstream(() => syncLinkedProfiles(ctx));
    audit(db(), req, 'profile.trash_synced', { details: { synced } });
    return { synced };
  });

  // ---------------- Indexers ----------------
  const indexerView = (i: typeof indexers.$inferSelect) => ({ ...i, apiKey: undefined, hasApiKey: Boolean(i.apiKey), categories: JSON.parse(i.categories) as number[] });
  const indexerBody = z.object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(['newznab', 'torznab']),
    url: z.url({ protocol: /^https?$/ }).max(1000),
    apiKey: z.string().max(500).nullable().optional(),
    categories: z.array(z.number().int().min(1000).max(9999)).max(50).default([]),
    enabled: z.boolean().default(true),
    priority: z.number().int().min(1).max(50).default(25),
  });

  app.get('/api/indexers', { config: { access: 'admin' } }, async () => db().select().from(indexers).orderBy(asc(indexers.priority), asc(indexers.name)).all().map(indexerView));

  app.post('/api/indexers', { config: { access: 'admin' } }, async (req) => {
    const b = parse(indexerBody, req.body);
    const r = db().insert(indexers).values({ ...b, apiKey: sealSecret(ctx, b.apiKey), categories: JSON.stringify(b.categories) }).returning().get();
    audit(db(), req, 'indexer.created', { target: b.name });
    return indexerView(r);
  });

  app.put('/api/indexers/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(indexerBody, req.body);
    const cur = db().select().from(indexers).where(eq(indexers.id, id)).get();
    if (!cur) throw notFound();
    db()
      .update(indexers)
      .set({ ...b, apiKey: b.apiKey === undefined ? cur.apiKey : sealSecret(ctx, b.apiKey), categories: JSON.stringify(b.categories) })
      .where(eq(indexers.id, id))
      .run();
    audit(db(), req, 'indexer.updated', { target: b.name });
    return indexerView(db().select().from(indexers).where(eq(indexers.id, id)).get()!);
  });

  app.delete('/api/indexers/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    db().delete(indexers).where(eq(indexers.id, id)).run();
    audit(db(), req, 'indexer.deleted', { target: String(id) });
    return { ok: true };
  });

  app.post('/api/indexers/:id/test', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const i = db().select().from(indexers).where(eq(indexers.id, id)).get();
    if (!i) throw notFound();
    try {
      const n = await testIndexer({ id: i.id, name: i.name, type: i.type, url: i.url, apiKey: openSecret(ctx, i.apiKey), categories: JSON.parse(i.categories) as number[] });
      return { ok: true, message: `${i.name} works (${n} recent releases)` };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  });

  /** Adds or updates one entry per Prowlarr indexer, searched through Prowlarr's proxy. */
  app.post('/api/indexers/prowlarr-sync', { config: { access: 'admin' } }, async (req) => {
    const p = ctx.settings.get('prowlarr');
    if (!p.url || !p.apiKey) throw badRequest('Set the Prowlarr URL and API key first');
    let list;
    try {
      list = await listProwlarrIndexers(p.url, p.apiKey);
    } catch (err) {
      throw new HttpError(502, (err as Error).message, 'upstream');
    }
    let added = 0;
    for (const pi of list) {
      const values = {
        name: `${pi.name} (Prowlarr)`,
        type: pi.protocol === 'torrent' ? ('torznab' as const) : ('newznab' as const),
        url: `${p.url.replace(/\/+$/, '')}/${pi.id}/api`,
        apiKey: sealSecret(ctx, p.apiKey),
        enabled: pi.enable,
        // Prowlarr and Cinemask share the same scale (1 is tried first, 50 last), so copy it across.
        priority: Number.isInteger(pi.priority) ? Math.min(50, Math.max(1, pi.priority!)) : 25,
        source: 'prowlarr' as const,
        prowlarrId: pi.id,
      };
      const existing = db().select().from(indexers).where(eq(indexers.prowlarrId, pi.id)).get();
      if (existing) db().update(indexers).set(values).where(eq(indexers.id, existing.id)).run();
      else {
        db().insert(indexers).values({ ...values, categories: '[]' }).run();
        added++;
      }
    }
    // Indexers removed from Prowlarr are removed here too.
    const ids = list.map((x) => x.id);
    for (const old of db().select().from(indexers).where(eq(indexers.source, 'prowlarr')).all()) {
      if (old.prowlarrId !== null && !ids.includes(old.prowlarrId)) db().delete(indexers).where(eq(indexers.id, old.id)).run();
    }
    audit(db(), req, 'indexer.prowlarr_synced', { details: { total: list.length, added } });
    return { total: list.length, added };
  });

  // ---------------- Download clients ----------------
  const clientView = (c: typeof downloadClients.$inferSelect) => ({ ...c, password: undefined, hasPassword: Boolean(c.password) });
  const clientBody = z.object({
    name: z.string().trim().min(1).max(100),
    type: z.enum(DOWNLOAD_CLIENT_TYPES),
    url: z.url({ protocol: /^https?$/ }).max(1000),
    username: z.string().max(200).nullable().optional(),
    password: z.string().max(500).nullable().optional(),
    category: z.string().trim().min(1).max(100).regex(/^[\w.-]+$/).default('cinemask'),
    enabled: z.boolean().default(true),
    priority: z.number().int().min(1).max(50).default(1),
  });

  app.get('/api/download-clients', { config: { access: 'admin' } }, async () => db().select().from(downloadClients).orderBy(asc(downloadClients.priority)).all().map(clientView));

  app.post('/api/download-clients', { config: { access: 'admin' } }, async (req) => {
    const b = parse(clientBody, req.body);
    const r = db()
      .insert(downloadClients)
      .values({ ...b, username: b.username ?? null, password: sealSecret(ctx, b.password), protocol: CLIENT_PROTOCOL[b.type] })
      .returning()
      .get();
    audit(db(), req, 'download_client.created', { target: b.name });
    return clientView(r);
  });

  app.put('/api/download-clients/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(clientBody, req.body);
    const cur = db().select().from(downloadClients).where(eq(downloadClients.id, id)).get();
    if (!cur) throw notFound();
    db()
      .update(downloadClients)
      .set({ ...b, username: b.username ?? null, password: b.password === undefined ? cur.password : sealSecret(ctx, b.password), protocol: CLIENT_PROTOCOL[b.type] })
      .where(eq(downloadClients.id, id))
      .run();
    audit(db(), req, 'download_client.updated', { target: b.name });
    return clientView(db().select().from(downloadClients).where(eq(downloadClients.id, id)).get()!);
  });

  app.delete('/api/download-clients/:id', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    db().delete(downloadClients).where(eq(downloadClients.id, id)).run();
    audit(db(), req, 'download_client.deleted', { target: String(id) });
    return { ok: true };
  });

  app.post('/api/download-clients/:id/test', { config: { access: 'admin' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const c = db().select().from(downloadClients).where(eq(downloadClients.id, id)).get();
    if (!c) throw notFound();
    try {
      const message = await createClient({ type: c.type as DownloadClientType, name: c.name, url: c.url, username: c.username, password: openSecret(ctx, c.password) }).test();
      return { ok: true, message };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  });
}
