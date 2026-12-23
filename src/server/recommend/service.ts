import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import type { AppContext } from "../context.js";
import {
  listItems,
  media,
  ratings,
  watchlistItems,
  type MediaKind,
} from "../db/schema.js";
import { IntegrationError } from "../integrations/http.js";
import { tmdbKind, type TmdbSearchResult } from "../integrations/tmdb.js";
import { forViewer } from "../kids/ratings.js";
import { cards, tmdbClient, type Card } from "../library/service.js";

/** A title recommendations start from, with how much it counts (a five-star favorite more than a watchlist pick). */
export interface Seed {
  kind: MediaKind;
  tmdbId: number;
  title: string;
  year: number | null;
  weight: number;
}

export type Recommendation = Card & { because: string[]; score: number };

/** Seeds looked up per request: each costs a TMDB call or two (cached a day), so a long list is sampled. */
export const MAX_SEEDS = 12;
/** Below this many TMDB recommendations, TMDB's "similar" titles fill in. */
const FEW_RECOMMENDATIONS = 8;
const MAX_RESULTS = 60;

const key = (kind: MediaKind, tmdbId: number) => `${kind}:${tmdbId}`;

/** Picks at most `max` seeds spread evenly over the whole list, so a long list isn't judged by its first few titles. */
export function spread<T>(items: T[], max = MAX_SEEDS): T[] {
  if (items.length <= max) return items;
  const step = items.length / max;
  return Array.from({ length: max }, (_, i) => items[Math.floor(i * step)]!);
}

/** The person's favorites: titles they rated four or five stars, then what's on their watchlist. */
export function favoriteSeeds(ctx: AppContext, userId: number): Seed[] {
  const loved = ctx.db
    .select({
      kind: ratings.kind,
      tmdbId: ratings.tmdbId,
      stars: ratings.stars,
      title: media.title,
      year: media.year,
    })
    .from(ratings)
    .innerJoin(
      media,
      and(eq(media.kind, ratings.kind), eq(media.tmdbId, ratings.tmdbId)),
    )
    .where(and(eq(ratings.userId, userId), gte(ratings.stars, 4)))
    .orderBy(desc(ratings.stars), desc(ratings.updatedAt))
    .limit(MAX_SEEDS)
    .all()
    .map((r) => ({
      kind: r.kind,
      tmdbId: r.tmdbId,
      title: r.title,
      year: r.year,
      weight: r.stars === 5 ? 1 : 0.8,
    }));
  const wanted = ctx.db
    .select({
      kind: watchlistItems.kind,
      tmdbId: watchlistItems.tmdbId,
      title: watchlistItems.title,
    })
    .from(watchlistItems)
    .where(eq(watchlistItems.userId, userId))
    .orderBy(desc(watchlistItems.createdAt))
    .limit(MAX_SEEDS)
    .all()
    .map((r) => ({ ...r, year: null, weight: 0.7 }));
  return dedupe([...loved, ...wanted]).slice(0, MAX_SEEDS);
}

/** Seeds from one of the shared lists, sampled across the whole list. */
export function listSeeds(ctx: AppContext, listId: number): Seed[] {
  const items = ctx.db
    .select({
      kind: listItems.kind,
      tmdbId: listItems.tmdbId,
      title: listItems.title,
      year: listItems.year,
    })
    .from(listItems)
    .where(eq(listItems.listId, listId))
    .orderBy(asc(listItems.position))
    .all();
  return spread(items).map((i) => ({ ...i, weight: 1 }));
}

/** Seeds from titles the person picked. Names come from the local catalog, or TMDB for titles not seen before. */
export async function pickedSeeds(
  ctx: AppContext,
  picked: { kind: MediaKind; tmdbId: number }[],
): Promise<Seed[]> {
  const unique = dedupe(picked).slice(0, MAX_SEEDS);
  const known = new Map<string, { title: string; year: number | null }>();
  for (const kind of ["movie", "show"] as const) {
    const ids = unique.filter((p) => p.kind === kind).map((p) => p.tmdbId);
    if (!ids.length) continue;
    for (const r of ctx.db
      .select({ tmdbId: media.tmdbId, title: media.title, year: media.year })
      .from(media)
      .where(and(eq(media.kind, kind), inArray(media.tmdbId, ids)))
      .all())
      known.set(key(kind, r.tmdbId), r);
  }
  const tmdb = tmdbClient(ctx);
  return Promise.all(
    unique.map(async (p): Promise<Seed> => {
      let found = known.get(key(p.kind, p.tmdbId));
      if (!found && tmdb.configured) {
        const t = await (
          p.kind === "movie" ? tmdb.movie(p.tmdbId) : tmdb.show(p.tmdbId)
        ).catch(() => null);
        const date = t
          ? "title" in t
            ? t.release_date
            : t.first_air_date
          : null;
        if (t)
          found = {
            title: "title" in t ? t.title : t.name,
            year: Number(date?.slice(0, 4)) || null,
          };
      }
      return {
        kind: p.kind,
        tmdbId: p.tmdbId,
        title: found?.title ?? `TMDB ${p.tmdbId}`,
        year: found?.year ?? null,
        weight: 1,
      };
    }),
  );
}

function dedupe<T extends { kind: MediaKind; tmdbId: number }>(
  items: T[],
): T[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = key(i.kind, i.tmdbId);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Pools TMDB's recommendations for every seed. A title scores more the higher it ranks for a seed and the
 * more seeds point to it, so something three favorites agree on beats the top pick of just one.
 * Seeds themselves and anything in `exclude` (what the person already rated) are left out.
 */
export function score(
  seeds: Seed[],
  found: { seed: Seed; results: TmdbSearchResult[] }[],
  exclude: Set<string>,
): {
  kind: MediaKind;
  result: TmdbSearchResult;
  score: number;
  because: string[];
}[] {
  const skip = new Set([
    ...exclude,
    ...seeds.map((s) => key(s.kind, s.tmdbId)),
  ]);
  const pool = new Map<
    string,
    {
      kind: MediaKind;
      result: TmdbSearchResult;
      score: number;
      because: { title: string; points: number }[];
    }
  >();
  for (const { seed, results } of found) {
    results.forEach((r, rank) => {
      if (r.adult) return;
      const k = key(seed.kind, r.id);
      if (skip.has(k)) return;
      const points = seed.weight / (1 + rank * 0.15);
      const entry = pool.get(k) ?? {
        kind: seed.kind,
        result: r,
        score: 0,
        because: [],
      };
      // One seed counts once, even if TMDB lists the title under both recommendations and similar.
      const prior = entry.because.find((b) => b.title === seed.title);
      if (prior) {
        if (points <= prior.points) return;
        entry.score += points - prior.points;
        prior.points = points;
      } else {
        entry.score += points;
        entry.because.push({ title: seed.title, points });
      }
      pool.set(k, entry);
    });
  }
  return [...pool.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.result.vote_average ?? 0) - (a.result.vote_average ?? 0),
    )
    .map((e) => ({
      kind: e.kind,
      result: e.result,
      score: Math.round(e.score * 100) / 100,
      because: e.because
        .sort((a, b) => b.points - a.points)
        .map((b) => b.title),
    }));
}

/** Recommendations for a person from the given seeds, best first. */
export async function recommend(
  ctx: AppContext,
  userId: number,
  seeds: Seed[],
  opts: { kind?: MediaKind; hideOnServer?: boolean } = {},
): Promise<{ seeds: Omit<Seed, "weight">[]; results: Recommendation[] }> {
  const used = opts.kind ? seeds.filter((s) => s.kind === opts.kind) : seeds;
  const tmdb = tmdbClient(ctx);
  const shown = used.map(({ kind, tmdbId, title, year }) => ({
    kind,
    tmdbId,
    title,
    year,
  }));
  if (!tmdb.configured || !used.length) return { seeds: shown, results: [] };

  let failure: unknown = null;
  const found = await Promise.all(
    used.map(async (seed) => {
      const kind = tmdbKind(seed.kind);
      try {
        const recs =
          (await tmdb.recommendations(kind, seed.tmdbId)).results ?? [];
        // "Similar" only fills in, so its failure never costs the recommendations already found.
        const more =
          recs.length < FEW_RECOMMENDATIONS
            ? ((await tmdb.similar(kind, seed.tmdbId).catch(() => null))
                ?.results ?? [])
            : [];
        return { seed, results: [...recs, ...more] };
      } catch (err) {
        failure ??= err;
        return { seed, results: [] };
      }
    }),
  );
  // Every lookup failed: TMDB is down or the key is wrong, so say so rather than show an empty page.
  if (
    failure &&
    found.every((f) => !f.results.length) &&
    failure instanceof IntegrationError
  )
    throw failure;

  const rated = new Set(
    ctx.db
      .select({ kind: ratings.kind, tmdbId: ratings.tmdbId })
      .from(ratings)
      .where(eq(ratings.userId, userId))
      .all()
      .map((r) => key(r.kind, r.tmdbId)),
  );
  const ranked = score(used, found, rated);
  const out: Recommendation[] = [];
  for (const kind of ["movie", "show"] as const) {
    const ofKind = ranked.filter((r) => r.kind === kind);
    cards(
      ctx,
      ofKind.map((r) => r.result),
      kind,
    ).forEach((c, i) =>
      out.push({ ...c, because: ofKind[i]!.because, score: ofKind[i]!.score }),
    );
  }
  const wanted = out
    .filter(
      (c) =>
        !opts.hideOnServer ||
        (c.availability.status !== "on_server" &&
          c.availability.status !== "partial"),
    )
    .sort((a, b) => b.score - a.score);
  // Kids profiles and the "Only show titles in" language apply here like everywhere else people browse.
  return {
    seeds: shown,
    results: (await forViewer(ctx, userId, wanted)).slice(0, MAX_RESULTS),
  };
}
