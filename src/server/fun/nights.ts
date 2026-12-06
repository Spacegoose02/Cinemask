import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/log.js';
import type { AppContext } from '../context.js';
import { MEDIA_KINDS, RSVP_ANSWERS, libraryItems, media, movieNightPicks, movieNightRsvps, movieNightVotes, movieNights, ratings, users, type MediaKind } from '../db/schema.js';
import { assertSuitable, forViewer } from '../kids/ratings.js';
import { availabilityFor, refreshMetadata } from '../library/service.js';
import { upstream } from '../library/routes.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { notify } from '../notify/service.js';
import { familyFavorites, nameOf } from './ratings.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const nightBody = z.object({
  startsAt: z.number().int().positive(),
  note: z.string().trim().max(500).nullish(),
});
const idParam = z.object({ id: z.coerce.number().int().positive() });

type Night = typeof movieNights.$inferSelect;

function guests(ctx: AppContext, nightIds: number[]) {
  if (!nightIds.length) return [];
  return ctx.db
    .select({ nightId: movieNightRsvps.nightId, userId: movieNightRsvps.userId, answer: movieNightRsvps.answer, username: users.username, displayName: users.displayName, role: users.role, maxAge: users.maxAge })
    .from(movieNightRsvps)
    .innerJoin(users, eq(users.id, movieNightRsvps.userId))
    .where(inArray(movieNightRsvps.nightId, nightIds))
    .all();
}

/** The most titles on one night's shortlist. */
export const SHORTLIST_MAX = 12;

const titleKey = (kind: string, tmdbId: number) => `${kind}:${tmdbId}`;

/** Each night's shortlist, with what the family needs to choose: length, age rating, genres, family stars and votes. */
function shortlists(ctx: AppContext, nightIds: number[], me: number, detail: boolean) {
  if (!nightIds.length) return new Map<number, ReturnType<typeof shape>[]>();
  const picks = ctx.db.select().from(movieNightPicks).where(inArray(movieNightPicks.nightId, nightIds)).orderBy(asc(movieNightPicks.createdAt)).all();
  const votes = ctx.db
    .select({ nightId: movieNightVotes.nightId, userId: movieNightVotes.userId, kind: movieNightVotes.kind, tmdbId: movieNightVotes.tmdbId, username: users.username, displayName: users.displayName })
    .from(movieNightVotes)
    .innerJoin(users, eq(users.id, movieNightVotes.userId))
    .where(inArray(movieNightVotes.nightId, nightIds))
    .all();
  const meta = new Map<string, typeof media.$inferSelect>();
  const stars = new Map<string, { name: string; stars: number }[]>();
  const avail = new Map<string, string>();
  for (const kind of MEDIA_KINDS) {
    const ids = [...new Set(picks.filter((p) => p.kind === kind).map((p) => p.tmdbId))];
    if (!ids.length) continue;
    for (const m of ctx.db.select().from(media).where(and(eq(media.kind, kind), inArray(media.tmdbId, ids))).all()) meta.set(titleKey(kind, m.tmdbId), m);
    const rated = ctx.db
      .select({ tmdbId: ratings.tmdbId, stars: ratings.stars, username: users.username, displayName: users.displayName })
      .from(ratings)
      .innerJoin(users, eq(users.id, ratings.userId))
      .where(and(eq(ratings.kind, kind), inArray(ratings.tmdbId, ids)))
      .all();
    for (const r of rated) {
      const k = titleKey(kind, r.tmdbId);
      stars.set(k, [...(stars.get(k) ?? []), { name: nameOf(r), stars: r.stars }]);
    }
    for (const [id, a] of availabilityFor(ctx, kind, ids.map((tmdbId) => ({ tmdbId })))) avail.set(titleKey(kind, id), a.status);
  }
  function shape(p: typeof movieNightPicks.$inferSelect) {
    const k = titleKey(p.kind, p.tmdbId);
    const m = meta.get(k);
    const mine = votes.filter((v) => v.nightId === p.nightId && v.kind === p.kind && v.tmdbId === p.tmdbId);
    const family = stars.get(k) ?? [];
    return {
      kind: p.kind,
      tmdbId: p.tmdbId,
      title: p.title,
      year: p.year,
      posterPath: m?.posterOverride ?? p.posterPath,
      addedBy: p.addedBy,
      addedByName: p.addedByName,
      runtime: m?.runtime ?? null,
      certification: m?.certification || null,
      genres: m?.genres ? (JSON.parse(m.genres) as string[]) : [],
      rating: m?.rating ?? null,
      availability: avail.get(k) ?? null,
      familyStars: family.length ? { average: Math.round((family.reduce((a, r) => a + r.stars, 0) / family.length) * 10) / 10, count: family.length } : null,
      votes: mine.map(nameOf),
      myVote: mine.some((v) => v.userId === me),
      ...(detail ? { overview: m?.overview ?? null, familyRatings: family } : {}),
    };
  }
  const out = new Map<number, ReturnType<typeof shape>[]>();
  for (const p of picks) out.set(p.nightId, [...(out.get(p.nightId) ?? []), shape(p)]);
  return out;
}

function present(ctx: AppContext, nights: Night[], me: number, detail = false) {
  const ids = nights.map((n) => n.id);
  const all = guests(ctx, ids);
  const lists = shortlists(ctx, ids, me, detail);
  return nights.map((n) => {
    const mine = all.filter((g) => g.nightId === n.id);
    return {
      ...n,
      decided: n.tmdbId !== null,
      mine: n.hostId === me,
      myAnswer: mine.find((g) => g.userId === me)?.answer ?? null,
      // A kids profile's age limit, so the family (and Buster) can keep the pick suitable for everyone coming.
      rsvps: mine.map((g) => ({ userId: g.userId, name: nameOf(g), answer: g.answer, ...(detail && g.role === 'user' && g.maxAge !== null ? { maxAge: g.maxAge } : {}) })),
      shortlist: lists.get(n.id) ?? [],
    };
  });
}

/** Only the host or a manager can change or call off a movie night. */
function ownNight(ctx: AppContext, req: FastifyRequest, id: number): Night {
  const night = ctx.db.select().from(movieNights).where(eq(movieNights.id, id)).get();
  if (!night) throw notFound('No such movie night');
  const u = req.user!;
  if (night.hostId !== u.id && u.role === 'user') throw forbidden('Only the host or a manager can change this movie night');
  return night;
}

/** Ready-made shortlists to start from, all from what's already on the server so the family can watch them tonight. */
export const STARTERS = [
  { id: 'favorites', label: 'Family favorites', description: 'What the household rates best' },
  { id: 'holiday', label: 'Holiday movies', description: 'Christmas and holiday films on the server' },
  { id: 'unwatched', label: 'Not watched yet', description: 'On the server, never played' },
  { id: 'short', label: 'Short and sweet', description: 'Movies under 100 minutes' },
  { id: 'little-ones', label: 'Fine for little ones', description: 'Rated G, PG or similar' },
  { id: 'recent', label: 'Just added', description: 'The newest movies on the server' },
] as const;
export type StarterId = (typeof STARTERS)[number]['id'];
const STARTER_IDS = STARTERS.map((x) => x.id) as [StarterId, ...StarterId[]];
const STARTER_SIZE = 8;
const HOLIDAY_WORDS = ['christmas', 'xmas', 'santa', 'grinch', 'holiday', 'reindeer', 'north pole', 'elf', 'nutcracker', 'scrooge', 'snowman'];

/** Up to eight titles for a starter list, shuffled where there are more than that so "Shuffle" gives new ideas. */
export async function starterTitles(ctx: AppContext, userId: number, id: StarterId) {
  type T = { kind: MediaKind; tmdbId: number; title: string; year: number | null; posterPath: string | null };
  let rows: T[];
  if (id === 'favorites') {
    rows = familyFavorites(ctx, { limit: 20 }).filter((r) => r.availability.status === 'on_server');
  } else {
    // Movies on a media server, one row each.
    const where: SQL[] = [eq(libraryItems.kind, 'movie')];
    let order: SQL = sql`random()`;
    if (id === 'holiday') where.push(or(...HOLIDAY_WORDS.flatMap((w) => [sql`lower(${media.title}) LIKE ${`%${w}%`}`, sql`lower(coalesce(${media.overview}, '')) LIKE ${`%${w}%`}`]))!);
    if (id === 'unwatched') where.push(sql`coalesce(${libraryItems.viewCount}, 0) = 0`);
    if (id === 'short') where.push(sql`${media.runtime} > 0 AND ${media.runtime} < 100`);
    if (id === 'little-ones') where.push(sql`${media.minAge} IS NOT NULL AND ${media.minAge} <= 8`);
    if (id === 'recent') order = desc(sql`max(${libraryItems.addedAt})`);
    rows = ctx.db
      .select({ kind: media.kind, tmdbId: media.tmdbId, title: media.title, year: media.year, posterPath: sql<string | null>`coalesce(${media.posterOverride}, ${media.posterPath})` })
      .from(libraryItems)
      .innerJoin(media, and(eq(media.kind, libraryItems.kind), eq(media.tmdbId, libraryItems.tmdbId)))
      .where(and(...where))
      .groupBy(media.kind, media.tmdbId)
      .orderBy(order)
      .limit(40)
      .all();
  }
  if (id === 'favorites') rows = rows.sort(() => Math.random() - 0.5);
  return (await forViewer(ctx, userId, rows)).slice(0, STARTER_SIZE);
}

const nightName = (n: Night) => n.title ?? 'Movie night';

/** A night that has already happened can't have its shortlist changed. */
const stillAhead = (n: Night) => n.startsAt > Date.now() - 3 * HOUR;

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Sends "starting soon" for movie nights within the next hour, once each. */
export function remindMovieNights(ctx: AppContext, now = Date.now()): number {
  const due = ctx.db
    .select()
    .from(movieNights)
    .where(and(isNull(movieNights.remindedAt), gte(movieNights.startsAt, now), lte(movieNights.startsAt, now + HOUR)))
    .all();
  for (const n of due) {
    const coming = guests(ctx, [n.id]).filter((g) => g.answer === 'yes').map(nameOf);
    notify(ctx, {
      event: 'movie_night.reminder',
      title: 'Movie night soon',
      message: `${nightName(n)} starts at ${when(n.startsAt)}${coming.length ? `. Coming: ${coming.join(', ')}` : ''}`,
      data: { id: n.id, kind: n.kind, tmdbId: n.tmdbId, startsAt: n.startsAt, host: n.hostName, coming },
    });
    ctx.db.update(movieNights).set({ remindedAt: now }).where(eq(movieNights.id, n.id)).run();
  }
  return due.length;
}

export async function movieNightRoutes(app: FastifyInstance) {
  const ctx = app.ctx;

  /** Coming movie nights, plus the past week's so people can see how it went. */
  app.get('/api/movie-nights', { config: { access: 'user' } }, async (req) => {
    const nights = ctx.db.select().from(movieNights).where(gte(movieNights.startsAt, Date.now() - 7 * DAY)).orderBy(asc(movieNights.startsAt)).all();
    return present(ctx, nights, req.user!.id);
  });

  /** One night with its full shortlist: overviews, who rated what, and any kids profiles coming. Buster reads this to help choose. */
  app.get('/api/movie-nights/:id', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const night = ctx.db.select().from(movieNights).where(eq(movieNights.id, id)).get();
    if (!night) throw notFound('No such movie night');
    return present(ctx, [night], req.user!.id, true)[0];
  });

  // The film is optional: leave it out to plan the night first and build a shortlist to choose from.
  app.post('/api/movie-nights', { config: { access: 'user' } }, async (req) => {
    const body = parse(nightBody.extend({ kind: z.enum(MEDIA_KINDS).optional(), tmdbId: z.number().int().positive().optional() }), req.body);
    if ((body.kind === undefined) !== (body.tmdbId === undefined)) throw badRequest('Give both kind and tmdbId, or neither');
    if (body.startsAt < Date.now() - HOUR) throw badRequest('Pick a time in the future');
    if (body.startsAt > Date.now() + 366 * DAY) throw badRequest('Pick a time within the next year');
    let film: Pick<Night, 'kind' | 'tmdbId' | 'title' | 'year' | 'posterPath'> = { kind: null, tmdbId: null, title: null, year: null, posterPath: null };
    if (body.kind && body.tmdbId) {
      const row = await upstream(() => refreshMetadata(ctx, body.kind!, body.tmdbId!));
      if (!row) throw notFound('That title could not be found');
      film = { kind: body.kind, tmdbId: body.tmdbId, title: row.title, year: row.year, posterPath: row.posterOverride ?? row.posterPath };
    }
    const u = req.user!;
    const night = ctx.db
      .insert(movieNights)
      .values({ ...film, startsAt: body.startsAt, note: body.note || null, hostId: u.id, hostName: nameOf(u), createdAt: Date.now() })
      .returning()
      .get();
    // The host is coming, of course.
    ctx.db.insert(movieNightRsvps).values({ nightId: night.id, userId: u.id, answer: 'yes', updatedAt: Date.now() }).run();
    audit(ctx.db, req, 'movie_night.created', { target: night.kind ? `${night.kind}:${night.tmdbId}` : `night:${night.id}`, details: { id: night.id, startsAt: night.startsAt } });
    notify(ctx, {
      event: 'movie_night.created',
      title: 'Movie night planned',
      message: night.title ? `${nameOf(u)} planned ${night.title} for ${when(night.startsAt)}` : `${nameOf(u)} planned a movie night for ${when(night.startsAt)}. Add your picks to the shortlist!`,
      data: { id: night.id, kind: night.kind, tmdbId: night.tmdbId, startsAt: night.startsAt, host: night.hostName },
    });
    return present(ctx, [night], u.id)[0];
  });

  app.patch('/api/movie-nights/:id', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const body = parse(nightBody.partial(), req.body);
    const night = ownNight(ctx, req, id);
    if (body.startsAt !== undefined && body.startsAt < Date.now() - HOUR) throw badRequest('Pick a time in the future');
    const set: Partial<Night> = {};
    if (body.startsAt !== undefined && body.startsAt !== night.startsAt) Object.assign(set, { startsAt: body.startsAt, remindedAt: null });
    if (body.note !== undefined) set.note = body.note || null;
    if (Object.keys(set).length) ctx.db.update(movieNights).set(set).where(eq(movieNights.id, id)).run();
    audit(ctx.db, req, 'movie_night.updated', { target: `night:${id}`, details: { id, ...body } });
    return present(ctx, [ctx.db.select().from(movieNights).where(eq(movieNights.id, id)).get()!], req.user!.id)[0];
  });

  app.delete('/api/movie-nights/:id', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const night = ownNight(ctx, req, id);
    ctx.db.delete(movieNights).where(eq(movieNights.id, id)).run();
    audit(ctx.db, req, 'movie_night.deleted', { target: `night:${id}`, details: { id, title: night.title, startsAt: night.startsAt } });
    return { ok: true };
  });

  app.put('/api/movie-nights/:id/rsvp', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { answer } = parse(z.object({ answer: z.enum(RSVP_ANSWERS) }), req.body);
    const night = ctx.db.select().from(movieNights).where(eq(movieNights.id, id)).get();
    if (!night) throw notFound('No such movie night');
    ctx.db
      .insert(movieNightRsvps)
      .values({ nightId: id, userId: req.user!.id, answer, updatedAt: Date.now() })
      .onConflictDoUpdate({ target: [movieNightRsvps.nightId, movieNightRsvps.userId], set: { answer, updatedAt: Date.now() } })
      .run();
    return present(ctx, [night], req.user!.id)[0];
  });

  // ---- The shortlist: everyone adds what they'd like to watch, votes, and the host (or Buster, with a click) picks ----

  const pickBody = z.object({ kind: z.enum(MEDIA_KINDS), tmdbId: z.number().int().positive() });
  const pickParams = idParam.extend({ kind: z.enum(MEDIA_KINDS), tmdbId: z.coerce.number().int().positive() });
  const findNight = (id: number) => {
    const night = ctx.db.select().from(movieNights).where(eq(movieNights.id, id)).get();
    if (!night) throw notFound('No such movie night');
    return night;
  };
  const findPick = (id: number, kind: MediaKind, tmdbId: number) =>
    ctx.db.select().from(movieNightPicks).where(and(eq(movieNightPicks.nightId, id), eq(movieNightPicks.kind, kind), eq(movieNightPicks.tmdbId, tmdbId))).get();
  const fresh = (req: FastifyRequest, id: number) => present(ctx, [findNight(id)], req.user!.id)[0];

  app.post('/api/movie-nights/:id/picks', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { kind, tmdbId } = parse(pickBody, req.body);
    const night = findNight(id);
    if (!stillAhead(night)) throw badRequest('That movie night is over');
    if (findPick(id, kind, tmdbId)) return fresh(req, id);
    const count = ctx.db.select({ kind: movieNightPicks.kind }).from(movieNightPicks).where(eq(movieNightPicks.nightId, id)).all().length;
    if (count >= SHORTLIST_MAX) throw conflict(`The shortlist is full (${SHORTLIST_MAX} titles). Take one off first.`);
    const u = req.user!;
    // A kids profile can only suggest titles it's allowed to see.
    await assertSuitable(ctx, u.id, kind, tmdbId);
    const row = await upstream(() => refreshMetadata(ctx, kind, tmdbId));
    if (!row) throw notFound('That title could not be found');
    ctx.db
      .insert(movieNightPicks)
      .values({ nightId: id, kind, tmdbId, title: row.title, year: row.year, posterPath: row.posterOverride ?? row.posterPath, addedBy: u.id, addedByName: nameOf(u), createdAt: Date.now() })
      .onConflictDoNothing()
      .run();
    audit(ctx.db, req, 'movie_night.pick_added', { target: `${kind}:${tmdbId}`, details: { id, title: row.title } });
    return fresh(req, id);
  });

  app.get('/api/movie-nights/starters', { config: { access: 'user' } }, async () => STARTERS);

  app.get('/api/movie-nights/starters/:starter', { config: { access: 'user' } }, async (req) => {
    const { starter } = parse(z.object({ starter: z.enum(STARTER_IDS) }), req.params);
    return { ...STARTERS.find((x) => x.id === starter)!, items: await starterTitles(ctx, req.user!.id, starter) };
  });

  /** Several titles at once, e.g. from a starter list. Titles already on the shortlist are skipped; it stops when the list is full. */
  app.post('/api/movie-nights/:id/picks/bulk', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { items } = parse(z.object({ items: z.array(pickBody).min(1).max(SHORTLIST_MAX) }), req.body);
    const night = findNight(id);
    if (!stillAhead(night)) throw badRequest('That movie night is over');
    const u = req.user!;
    let count = ctx.db.select({ kind: movieNightPicks.kind }).from(movieNightPicks).where(eq(movieNightPicks.nightId, id)).all().length;
    const added: string[] = [];
    for (const { kind, tmdbId } of items) {
      if (count >= SHORTLIST_MAX) break;
      if (findPick(id, kind, tmdbId)) continue;
      const ok = await assertSuitable(ctx, u.id, kind, tmdbId).then(() => true, () => false);
      if (!ok) continue;
      const row = await upstream(() => refreshMetadata(ctx, kind, tmdbId));
      if (!row) continue;
      ctx.db
        .insert(movieNightPicks)
        .values({ nightId: id, kind, tmdbId, title: row.title, year: row.year, posterPath: row.posterOverride ?? row.posterPath, addedBy: u.id, addedByName: nameOf(u), createdAt: Date.now() })
        .onConflictDoNothing()
        .run();
      added.push(row.title);
      count++;
    }
    if (added.length) audit(ctx.db, req, 'movie_night.pick_added', { target: `night:${id}`, details: { id, titles: added } });
    return fresh(req, id);
  });

  /** Whoever added a title can take it off again, and so can the host or a manager. */
  app.delete('/api/movie-nights/:id/picks/:kind/:tmdbId', { config: { access: 'user' } }, async (req) => {
    const { id, kind, tmdbId } = parse(pickParams, req.params);
    const night = findNight(id);
    const pick = findPick(id, kind, tmdbId);
    if (!pick) throw notFound('That title is not on the shortlist');
    const u = req.user!;
    if (pick.addedBy !== u.id && night.hostId !== u.id && u.role === 'user') throw forbidden('Only whoever added it, the host or a manager can take it off');
    ctx.db.delete(movieNightPicks).where(and(eq(movieNightPicks.nightId, id), eq(movieNightPicks.kind, kind), eq(movieNightPicks.tmdbId, tmdbId))).run();
    audit(ctx.db, req, 'movie_night.pick_removed', { target: `${kind}:${tmdbId}`, details: { id, title: pick.title } });
    return fresh(req, id);
  });

  /** One vote each; voting again moves it. */
  app.put('/api/movie-nights/:id/vote', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { kind, tmdbId } = parse(pickBody, req.body);
    const night = findNight(id);
    if (!stillAhead(night)) throw badRequest('That movie night is over');
    if (!findPick(id, kind, tmdbId)) throw notFound('That title is not on the shortlist');
    const now = Date.now();
    ctx.db
      .insert(movieNightVotes)
      .values({ nightId: id, userId: req.user!.id, kind, tmdbId, updatedAt: now })
      .onConflictDoUpdate({ target: [movieNightVotes.nightId, movieNightVotes.userId], set: { kind, tmdbId, updatedAt: now } })
      .run();
    return fresh(req, id);
  });

  app.delete('/api/movie-nights/:id/vote', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    findNight(id);
    ctx.db.delete(movieNightVotes).where(and(eq(movieNightVotes.nightId, id), eq(movieNightVotes.userId, req.user!.id))).run();
    return fresh(req, id);
  });

  /** Settles the night on a title from its shortlist. Only the host or a manager. */
  app.post('/api/movie-nights/:id/choose', { config: { access: 'user' } }, async (req) => {
    const { id } = parse(idParam, req.params);
    const { kind, tmdbId } = parse(pickBody, req.body);
    const night = ownNight(ctx, req, id);
    if (!stillAhead(night)) throw badRequest('That movie night is over');
    const pick = findPick(id, kind, tmdbId);
    if (!pick) throw badRequest('Add it to the shortlist first');
    ctx.db.update(movieNights).set({ kind, tmdbId, title: pick.title, year: pick.year, posterPath: pick.posterPath }).where(eq(movieNights.id, id)).run();
    audit(ctx.db, req, 'movie_night.chosen', { target: `${kind}:${tmdbId}`, details: { id, title: pick.title } });
    if (night.tmdbId !== tmdbId || night.kind !== kind) {
      notify(ctx, {
        event: 'movie_night.created',
        title: 'Movie night pick',
        message: `It's ${pick.title} for movie night, ${when(night.startsAt)}`,
        data: { id, kind, tmdbId, startsAt: night.startsAt, host: night.hostName },
      });
    }
    return fresh(req, id);
  });
}
