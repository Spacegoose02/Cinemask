/**
 * Runs Cinemask with a made-up family, library and catalog, for documentation screenshots and demos.
 * Nothing leaves the machine: TMDB and Plex are answered from scripts/demo/catalog.ts.
 *
 *   npm run build:web
 *   npx tsx scripts/demo/server.ts        # http://localhost:7979, sign in as alex / demo-password-123
 *
 * Then `npx tsx scripts/demo/screenshots.ts` refreshes docs/screenshots/.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { loadConfig } from '../../src/server/config.js';
import { downloads, monitored } from '../../src/server/db/schema.js';
import { Client } from '../../test/helpers.js';
import { byId, COLLECTIONS, GENRES, PEOPLE, PROVIDERS, TITLES, type DemoTitle } from './catalog.js';

export const DEMO_OWNER = { username: 'alex', password: 'demo-password-123' };
const PLEX = 'http://plex.demo:32400';
const DAY = 86_400_000;
const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').getTime();
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// ---- Fake TMDB ----

const result = (t: DemoTitle) => ({
  id: t.id,
  media_type: t.kind,
  ...(t.kind === 'movie' ? { title: t.title, original_title: t.title, release_date: t.date } : { name: t.title, original_name: t.title, first_air_date: t.date }),
  overview: t.overview,
  poster_path: `/p${t.id}.jpg`,
  backdrop_path: `/b${t.id}.jpg`,
  vote_average: t.rating,
  popularity: 100 - (t.id % 100),
  genre_ids: t.genres,
  original_language: 'en',
  adult: false,
});
const paged = (items: DemoTitle[]) => ({ page: 1, total_pages: 1, total_results: items.length, results: items.map(result) });

/** When each season starts: the newest season of a running show started a few weeks ago, the rest a year apart. */
function seasonStart(t: DemoTitle, season: number) {
  const count = t.seasons!.length;
  const first = new Date(t.date).getTime();
  if (t.status === 'Ended') return first + (season - 1) * 365 * DAY;
  const newest = today - ((t.id % 4) + 3) * 7 * DAY;
  return season === count ? Math.max(first, newest) : Math.min(first + (season - 1) * 365 * DAY, newest - (count - season) * 200 * DAY);
}
const airDate = (t: DemoTitle, season: number, ep: number) => seasonStart(t, season) + (ep - 1) * 7 * DAY;

const EPISODE_NAMES = ['Pilot', 'Low Tide', 'The Signal', 'Old Friends', 'Crossing Over', 'Lights Out', 'Second Chances', 'The Long Night', 'Homecoming', 'Breakwater', 'Small Hours', 'Finale'];

const cast = (t: DemoTitle) =>
  [0, 1, 2, 3, 4].map((i) => {
    const p = PEOPLE[(t.id + i * 3) % PEOPLE.length]!;
    return { id: p.id, name: p.name, character: ['Captain', 'June', 'The Stranger', 'Grandpa', 'Officer Reyes'][i]!, profile_path: `/f${p.id}.jpg`, order: i };
  });

function movie(t: DemoTitle) {
  const col = COLLECTIONS.find((c) => c.id === t.collection);
  return {
    ...result(t),
    runtime: t.runtime,
    status: new Date(t.date).getTime() > Date.now() ? 'Post Production' : 'Released',
    genres: t.genres.map((id) => ({ id, name: GENRES[id] })),
    imdb_id: `tt9${t.id}`,
    videos: { results: [] },
    release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ type: 3, release_date: `${t.date}T00:00:00.000Z`, certification: t.genres.includes(10751) ? 'PG' : 'PG-13' }, { type: 4, release_date: `${iso(new Date(t.date).getTime() + 45 * DAY)}T00:00:00.000Z` }] }] },
    belongs_to_collection: col ? { id: col.id, name: col.name, poster_path: `/p${col.parts[0]}.jpg` } : null,
    credits: { cast: cast(t) },
  };
}

function show(t: DemoTitle) {
  const n = t.seasons!.length;
  const next = (() => {
    for (let ep = 1; ep <= t.seasons![n - 1]!; ep++) if (airDate(t, n, ep) >= today) return { air_date: iso(airDate(t, n, ep)), season_number: n, episode_number: ep, name: EPISODE_NAMES[(ep - 1) % 12]! };
    return null;
  })();
  return {
    ...result(t),
    status: t.status,
    genres: t.genres.map((id) => ({ id, name: GENRES[id] })),
    networks: [{ id: 1, name: t.network }],
    episode_run_time: [t.genres.includes(16) ? 22 : 48],
    next_episode_to_air: next,
    seasons: t.seasons!.map((count, i) => ({ season_number: i + 1, name: `Season ${i + 1}`, episode_count: count, air_date: iso(seasonStart(t, i + 1)), poster_path: `/p${t.id}.jpg` })),
    external_ids: { imdb_id: `tt9${t.id}`, tvdb_id: 900000 + t.id },
    content_ratings: { results: [{ iso_3166_1: 'US', rating: t.genres.includes(10762) ? 'TV-Y' : 'TV-14' }] },
    videos: { results: [] },
    aggregate_credits: { cast: cast(t).map((c) => ({ ...c, roles: [{ character: c.character, episode_count: 8 }], total_episode_count: 8 })) },
  };
}

function season(t: DemoTitle, n: number) {
  return {
    season_number: n,
    episodes: Array.from({ length: t.seasons![n - 1]! }, (_, i) => ({
      episode_number: i + 1,
      name: EPISODE_NAMES[i % 12]!,
      air_date: iso(airDate(t, n, i + 1)),
      overview: 'Secrets surface as the town prepares for the storm of the decade.',
      still_path: `/s${t.id}-${n}-${i + 1}.jpg`,
      runtime: 45,
      episode_type: i + 1 === t.seasons![n - 1] ? 'finale' : 'standard',
    })),
  };
}

function tmdb(url: URL): unknown {
  const p = url.pathname.replace(/^\/3/, '');
  const q = (url.searchParams.get('query') ?? '').toLowerCase();
  const movies = TITLES.filter((t) => t.kind === 'movie');
  const shows = TITLES.filter((t) => t.kind === 'tv');
  const released = (list: DemoTitle[]) => list.filter((t) => new Date(t.date).getTime() <= Date.now());
  let match: RegExpMatchArray | null;
  if (p === '/configuration') return { images: {} };
  if (p.startsWith('/trending/')) return paged(p.includes('/movie/') ? released(movies) : p.includes('/tv/') ? shows : [...released(movies).slice(0, 8), ...shows.slice(0, 6)]);
  if (p === '/movie/popular') return paged([...released(movies)].sort((a, b) => b.rating - a.rating));
  if (p === '/tv/popular') return paged([...shows].sort((a, b) => b.rating - a.rating));
  if (p === '/movie/upcoming') return paged(movies.filter((t) => new Date(t.date).getTime() > Date.now() - 30 * DAY));
  if ((match = p.match(/^\/discover\/(movie|tv)$/))) {
    const genre = Number(url.searchParams.get('with_genres') ?? 0);
    return paged((match[1] === 'movie' ? released(movies) : shows).filter((t) => !genre || t.genres.includes(genre)));
  }
  if ((match = p.match(/^\/genre\/(movie|tv)\/list$/))) return { genres: Object.entries(GENRES).map(([id, name]) => ({ id: Number(id), name })) };
  if (p.startsWith('/watch/providers/')) return { results: PROVIDERS };
  if ((match = p.match(/^\/(movie|tv)\/(\d+)\/watch\/providers$/))) {
    const t = byId(Number(match[2]));
    const prov = PROVIDERS.find((x) => x.provider_name === t?.network);
    return { results: prov ? { US: { link: 'https://example.com', flatrate: [prov] } } : {} };
  }
  if ((match = p.match(/^\/(movie|tv)\/(\d+)\/recommendations$/))) {
    const t = byId(Number(match[2]));
    return paged(TITLES.filter((x) => x.kind === t?.kind && x.id !== t.id && x.genres.some((g) => t.genres.includes(g))).slice(0, 10));
  }
  if ((match = p.match(/^\/(movie|tv)\/(\d+)\/(images|videos)$/))) return match[3] === 'images' ? { posters: [{ file_path: `/p${match[2]}.jpg`, width: 1000, height: 1500, iso_639_1: 'en', vote_average: 5, vote_count: 10 }] } : { results: [] };
  if ((match = p.match(/^\/tv\/(\d+)\/season\/(\d+)$/))) {
    const t = byId(Number(match[1]));
    return t ? season(t, Number(match[2])) : new Response('{}', { status: 404 });
  }
  if ((match = p.match(/^\/(movie|tv)\/(\d+)$/))) {
    const t = byId(Number(match[2]));
    if (!t || t.kind !== match[1]) return new Response('{}', { status: 404 });
    return t.kind === 'movie' ? movie(t) : show(t);
  }
  if ((match = p.match(/^\/person\/(\d+)$/))) {
    const person = PEOPLE.find((x) => x.id === Number(match![1]));
    if (!person) return new Response('{}', { status: 404 });
    const credits = TITLES.filter((t) => cast(t).some((c) => c.id === person.id)).map((t) => ({ ...result(t), character: cast(t).find((c) => c.id === person.id)!.character, vote_count: 500 }));
    return { id: person.id, name: person.name, biography: `${person.name} is an actor known for warm, funny performances in family films and television.`, birthday: '1984-04-12', deathday: null, place_of_birth: 'Portland, Oregon', known_for_department: 'Acting', profile_path: `/f${person.id}.jpg`, combined_credits: { cast: credits, crew: [] } };
  }
  if ((match = p.match(/^\/collection\/(\d+)$/))) {
    const c = COLLECTIONS.find((x) => x.id === Number(match![1]));
    return c ? { id: c.id, name: c.name, overview: 'Every Lantern Keepers adventure.', poster_path: `/p${c.parts[0]}.jpg`, parts: c.parts.map((id) => result(byId(id)!)) } : new Response('{}', { status: 404 });
  }
  if (p === '/search/multi') return paged(TITLES.filter((t) => t.title.toLowerCase().includes(q)));
  if ((match = p.match(/^\/search\/(movie|tv)$/))) return paged(TITLES.filter((t) => t.kind === match![1] && t.title.toLowerCase().includes(q)));
  if (p.startsWith('/search/')) return { page: 1, total_pages: 1, total_results: 0, results: [] };
  if ((match = p.match(/^\/find\/tt9(\d+)$/))) {
    const t = byId(Number(match[1]));
    return { movie_results: t?.kind === 'movie' ? [result(t)] : [], tv_results: t?.kind === 'tv' ? [result(t)] : [] };
  }
  return new Response('{}', { status: 404 });
}

// ---- Fake Plex ----

const plexKey = (t: DemoTitle) => String(t.id);
/** Episodes that aired but aren't on the server, so Missing has something to show. */
const missing = (t: DemoTitle, s: number, e: number) => (t.id === 9201 && s === 3 && e >= 3) || (t.id === 9205 && s === 3 && e >= 2);

function plex(url: URL): unknown {
  const p = url.pathname;
  const lib = TITLES.filter((t) => t.onPlex);
  const added = (t: DemoTitle) => Math.floor((today - ((t.id * 7) % 60) * DAY) / 1000);
  if (p === '/') return { MediaContainer: { friendlyName: 'Family Plex', version: '1.41.3', machineIdentifier: 'demo-plex' } };
  if (p === '/library/sections') return { MediaContainer: { Directory: [{ key: '1', type: 'movie', title: 'Movies' }, { key: '2', type: 'show', title: 'TV Shows' }] } };
  if (p === '/library/sections/1/all') {
    return { MediaContainer: { Metadata: lib.filter((t) => t.kind === 'movie').map((t) => ({ ratingKey: plexKey(t), type: 'movie', title: t.title, year: t.year, addedAt: added(t), Guid: [{ id: `tmdb://${t.id}` }, { id: `imdb://tt9${t.id}` }], Media: [{ videoResolution: t.id % 3 === 0 ? '4k' : '1080' }], viewCount: t.id % 4 === 0 ? 0 : (t.id % 5) + 1, lastViewedAt: Math.floor((today - (t.id % 20) * DAY) / 1000) })) } };
  }
  if (p === '/library/sections/2/all') {
    const shows = lib.filter((t) => t.kind === 'tv');
    if (url.searchParams.get('type') === '4') {
      const eps = shows.flatMap((t) =>
        t.seasons!.flatMap((count, si) =>
          Array.from({ length: count }, (_, ei) => ({ s: si + 1, e: ei + 1 }))
            .filter(({ s, e }) => airDate(t, s, e) < today && !missing(t, s, e))
            .map(({ s, e }) => ({ ratingKey: `${t.id}${s}${e}`, grandparentRatingKey: plexKey(t), parentIndex: s, index: e, title: EPISODE_NAMES[(e - 1) % 12], addedAt: Math.floor((airDate(t, s, e) + DAY) / 1000), Media: [{ videoResolution: '1080' }], viewCount: s < t.seasons!.length ? 1 : 0 })),
        ),
      );
      return { MediaContainer: { Metadata: eps } };
    }
    return { MediaContainer: { Metadata: shows.map((t) => ({ ratingKey: plexKey(t), type: 'show', title: t.title, year: t.year, addedAt: added(t), Guid: [{ id: `tmdb://${t.id}` }, { id: `tvdb://${900000 + t.id}` }] })) } };
  }
  if (p === '/status/sessions') {
    return {
      MediaContainer: {
        Metadata: [
          { sessionKey: '1', ratingKey: '9107', type: 'movie', title: 'Biscuit and the Big Storm', year: 2024, viewOffset: 2_400_000, duration: 5_700_000, User: { title: 'Maya' }, Player: { title: 'Living Room TV', platform: 'Roku', state: 'playing', local: true }, Session: { id: 's1', bandwidth: 9800, location: 'lan' }, Media: [{ videoResolution: '1080' }] },
          { sessionKey: '2', ratingKey: '920533', grandparentRatingKey: '9205', type: 'episode', title: 'Old Friends', grandparentTitle: 'Crown of Ash', parentIndex: 2, index: 4, viewOffset: 900_000, duration: 3_300_000, User: { title: 'Sam' }, Player: { title: 'iPad', platform: 'iOS', state: 'paused', local: false }, Session: { id: 's2', bandwidth: 4200, location: 'wan' }, TranscodeSession: { videoDecision: 'transcode', audioDecision: 'copy' }, Media: [{ videoResolution: '720' }] },
        ],
      },
    };
  }
  if (p.endsWith('/collections')) return { MediaContainer: { Metadata: [] } };
  return { MediaContainer: {} };
}

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  let body: unknown;
  if (url.hostname === 'api.themoviedb.org') body = tmdb(url);
  else if (url.origin === PLEX) body = plex(url);
  else if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return realFetch(input, init);
  else return new Response('demo mode: offline', { status: 503 });
  if (body instanceof Response) return body;
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}) as typeof fetch;

// ---- Start and fill it ----

const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cinemask-demo-'));
const webDir = path.resolve('dist/web');
const config = { ...loadConfig({}), configDir, webDir: fs.existsSync(webDir) ? webDir : undefined, port: Number(process.env.PORT ?? 7979), host: '127.0.0.1', logLevel: 'warn' };
const built = await buildApp(config, { logger: false });
const { app } = built;

const ok = async (c: Client, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) => {
  const res = await c.req(method, url, body);
  if (res.statusCode >= 300) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
  return res.json() as Record<string, unknown>;
};

const owner = new Client(app);
await ok(owner, 'POST', '/api/setup', DEMO_OWNER);
await owner.refreshCsrf();
await ok(owner, 'PUT', '/api/settings/plex', { enabled: true, name: 'Family Plex', url: PLEX, token: 'demo-token', machineId: 'demo-plex' });
await ok(owner, 'PUT', '/api/settings/metadata', { tmdbApiKey: 'demo-key' });
await built.librarySync.run();

const family: Record<string, Client> = {};
for (const [name, role] of [['sam', 'manager'], ['maya', 'user'], ['jordan', 'user']] as const) {
  const password = `correct-horse-battery-${role}-1`;
  await ok(owner, 'POST', '/api/users', { username: name, displayName: name[0]!.toUpperCase() + name.slice(1), password, role });
  const c = new Client(app);
  await c.login(name, password);
  family[name] = c;
}
const { sam, maya, jordan } = family as Record<'sam' | 'maya' | 'jordan', Client>;

// Monitored titles, so Monitored, Missing and the calendar have something in them.
for (const id of [9201, 9202, 9203, 9205, 9206, 9210]) await ok(owner, 'POST', '/api/monitored', { kind: 'show', tmdbId: id, search: false });
for (const id of [9103, 9104, 9120, 9121, 9101, 9105, 9116]) await ok(owner, 'POST', '/api/monitored', { kind: 'movie', tmdbId: id, search: false });

// Requests from the family: some waiting, one declined, one approved.
await ok(maya, 'POST', '/api/requests', { kind: 'movie', tmdbId: 9123, note: 'For the sleepover on Saturday!' });
await ok(jordan, 'POST', '/api/requests', { kind: 'show', tmdbId: 9207 });
await ok(jordan, 'POST', '/api/requests', { kind: 'show', tmdbId: 9209 });
const snow = await ok(maya, 'POST', '/api/requests', { kind: 'movie', tmdbId: 9124 });
const arcade = await ok(jordan, 'POST', '/api/requests', { kind: 'movie', tmdbId: 9122 });
const reqId = (r: Record<string, unknown>) => (r.request as { id?: number } | undefined)?.id ?? (r.id as number);
await sam.req('POST', `/api/requests/${reqId(snow)}/approve`, {});
await sam.req('POST', `/api/requests/${reqId(arcade)}/decline`, { reason: 'Not out yet. Ask again in January!' });

// Downloads in a few states.
const now = Date.now();
const mon = (tmdbId: number) => app.ctx.db.select().from(monitored).all().find((r) => r.tmdbId === tmdbId)?.id ?? null;
app.ctx.db
  .insert(downloads)
  .values([
    { title: 'Paper.Moon.Rising.2024.1080p.WEB-DL.DDP5.1.H.264', quality: 'WEBDL-1080p', size: 6_400_000_000, protocol: 'torrent', indexer: 'DemoTracker', status: 'downloading', progress: 0.62, monitoredId: mon(9103), addedAt: now - 40 * 60_000 },
    { title: 'Harbor.Lights.S03E03.1080p.WEB.h264', quality: 'WEBDL-1080p', size: 1_900_000_000, protocol: 'usenet', indexer: 'DemoNZB', status: 'queued', progress: 0, monitoredId: mon(9201), episodes: JSON.stringify({ season: 3, episodes: [3] }), addedAt: now - 5 * 60_000 },
    { title: 'The.Long.Drive.2022.2160p.UHD.BluRay.x265', quality: 'Bluray-2160p', size: 24_100_000_000, protocol: 'torrent', indexer: 'DemoTracker', status: 'imported', progress: 1, monitoredId: mon(9104), addedAt: now - 2 * DAY, completedAt: now - 2 * DAY + 3_600_000, importedAt: now - 2 * DAY + 3_700_000 },
    { title: 'Crown.of.Ash.S03E02.720p.HDTV.x264', quality: 'HDTV-720p', size: 900_000_000, protocol: 'torrent', indexer: 'DemoTracker', status: 'failed', progress: 0.1, error: 'The download client reported the torrent as stalled', monitoredId: mon(9205), episodes: JSON.stringify({ season: 3, episodes: [2] }), addedAt: now - 6 * 3_600_000 },
  ])
  .run();

// Family ratings and reviews.
const rate = (c: Client, kind: string, id: number, stars: number, review?: string) => ok(c, 'PUT', `/api/ratings/${kind}/${id}`, { stars, review });
await rate(owner, 'movie', 9105, 5, 'Made me cry over a robot. Twice.');
await rate(sam, 'movie', 9105, 4);
await rate(maya, 'movie', 9107, 5, 'BISCUIT!!!');
await rate(jordan, 'movie', 9107, 4);
await rate(owner, 'movie', 9116, 4, 'Smart, fun heist. Great cast.');
await rate(sam, 'show', 9205, 5, 'Best show on the server.');
await rate(maya, 'show', 9202, 5);
await rate(jordan, 'movie', 9110, 3);
await rate(owner, 'movie', 9101, 5);
await rate(maya, 'movie', 9101, 5);

// A movie night this Friday with a shortlist.
const friday = new Date(today + (((5 - new Date(today).getUTCDay() + 7) % 7) || 7) * DAY + 19 * 3_600_000).getTime();
const night = await ok(owner, 'POST', '/api/movie-nights', { startsAt: friday, note: 'Pizza at 6:30, film at 7.' });
const nightId = night.id as number;
for (const [c, id] of [[owner, 9119], [maya, 9107], [jordan, 9110], [sam, 9116]] as const) await c.req('POST', `/api/movie-nights/${nightId}/picks`, { kind: 'movie', tmdbId: id });
await ok(maya, 'PUT', `/api/movie-nights/${nightId}/rsvp`, { answer: 'yes' });
await ok(jordan, 'PUT', `/api/movie-nights/${nightId}/rsvp`, { answer: 'maybe' });
await ok(sam, 'PUT', `/api/movie-nights/${nightId}/rsvp`, { answer: 'yes' });
for (const [c, id] of [[maya, 9107], [jordan, 9107], [sam, 9119]] as const) await c.req('PUT', `/api/movie-nights/${nightId}/vote`, { kind: 'movie', tmdbId: id });

await app.listen({ host: config.host, port: config.port });
console.log(`Cinemask demo on http://localhost:${config.port} (alex / ${DEMO_OWNER.password}), data in ${configDir}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().then(() => {
      fs.rmSync(configDir, { recursive: true, force: true });
      process.exit(0);
    });
  });
}
