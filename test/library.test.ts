import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureMedia } from '../src/server/library/service.js';
import { Client, createUser, makeApp, setupOwner } from './helpers.js';
import { refreshMediaServers } from '../src/server/arr/tracker.js';
import { BINGEBANDIT, bingeBanditRoutes, fakeFetch, JELLYFIN, jellyfinRoutes, PLEX, plexRoutes, tmdbRoutes } from './fakes.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let owner: Client;
beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t.app);
  await owner.req('PUT', '/api/settings/plex', { enabled: true, url: PLEX, token: 'plex-token' });
  await owner.req('PUT', '/api/settings/metadata', { tmdbApiKey: 'tmdb-key' });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

describe('Plex connection', () => {
  it('tests the connection and fills in the server id for Plex sign-in', async () => {
    const { calls } = fakeFetch(plexRoutes);
    const res = await owner.req('POST', '/api/integrations/plex/test');
    expect(res.json()).toEqual({ ok: true, message: 'Connected to Home Plex (Plex 1.41.0)' });
    expect(t.app.ctx.settings.get('auth').plex.serverMachineId).toBe('abc123');
    expect(calls[0]).not.toContain('plex-token'); // token goes in a header, not the URL
  });

  it('reports a rejected token without leaking it', async () => {
    fakeFetch({ [`${PLEX}/`]: () => new Response('', { status: 401 }) });
    const res = await owner.req('POST', '/api/integrations/plex/test');
    expect(res.json()).toEqual({ ok: false, message: 'Plex: the API key or token was rejected' });
  });
});

describe('library sync', () => {
  beforeEach(async () => {
    fakeFetch({ ...plexRoutes, ...tmdbRoutes });
    await t.librarySync.run();
  });

  it('imports movies, shows and episodes with quality', async () => {
    expect(t.librarySync.status.results.plex).toEqual({ ok: true, movies: 2, shows: 1, episodes: 2 });
    const lib = (await owner.req('GET', '/api/library?sort=title')).json();
    expect(lib.total).toBe(3);
    expect(lib.items.map((i: { title: string }) => i.title)).toEqual(['Bluey', 'Old Agent Movie', 'Paddington']);
    expect(lib.items.find((i: { title: string }) => i.title === 'Bluey').resolution).toBe('2160p');
  });

  it('sorts by size on disk from what the server reports, unknown sizes last', async () => {
    const titles = async (qs: string) => ((await owner.req('GET', `/api/library?sort=size${qs}`)).json().items as { title: string; sizeBytes: number | null }[]).map((i) => [i.title, i.sizeBytes]);
    // A show adds up its episodes; a file in two parts counts both.
    expect(await titles('')).toEqual([
      ['Paddington', 2_000_000_000],
      ['Bluey', 800_000_000],
      ['Old Agent Movie', null],
    ]);
    expect(await titles('&order=asc')).toEqual([
      ['Bluey', 800_000_000],
      ['Paddington', 2_000_000_000],
      ['Old Agent Movie', null],
    ]);
    expect((await owner.req('GET', '/api/library?sort=bogus')).statusCode).toBe(400);
  });

  it('shows the size on disk on title pages and for each season', async () => {
    expect((await owner.req('GET', '/api/media/movie/116149')).json().availability.sizeBytes).toBe(2_000_000_000);
    const s = (await owner.req('GET', '/api/media/show/82728')).json();
    expect(s.availability.sizeBytes).toBe(800_000_000);
    expect(s.seasons[0]).toMatchObject({ seasonNumber: 1, sizeBytes: 800_000_000 });
  });

  it('looks up TMDB ids for items only matched by IMDb', async () => {
    const lib = (await owner.req('GET', '/api/library?q=old')).json();
    expect(lib.items[0].tmdbId).toBe(999);
  });

  it('treats % and _ in searches literally', async () => {
    expect((await owner.req('GET', '/api/library?q=%25')).json().total).toBe(0);
  });

  it('filters by resolution and kind', async () => {
    expect((await owner.req('GET', '/api/library?resolution=1080p')).json().total).toBe(1);
    expect((await owner.req('GET', '/api/library?kind=show')).json().total).toBe(1);
  });

  it('recently added counts a show by its newest episode, and filters by kind and library', async () => {
    const items = async (qs = '') => (await owner.req('GET', `/api/library/recent${qs}`)).json().items as { title: string; addedAt: number }[];
    const recent = async (qs = '') => (await items(qs)).map((i) => i.title);
    expect(await recent()).toEqual(['Bluey', 'Paddington', 'Old Agent Movie']);
    // The show itself was added in March 2024; its newest episode in October.
    expect((await items('?kind=show'))[0]!.addedAt).toBe(1730000000 * 1000);
    expect(await recent('?kind=show')).toEqual(['Bluey']);
    expect(await recent('?library=Movies')).toEqual(['Paddington', 'Old Agent Movie']);
    expect(await recent('?library=Kids%20Movies')).toEqual([]);
  });

  it('syncs the library shortly after Cinemask changes media files', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const run = vi.spyOn(t.librarySync, 'run');
      t.app.ctx.onMediaChanged!();
      t.app.ctx.onMediaChanged!(); // a second import restarts the wait
      expect(run).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2 * 60 * 1000);
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists the Plex libraries and filters by one', async () => {
    const u = await createUser(owner, 'viewer', 'user');
    const user = new Client(t.app);
    await user.login('viewer', u.password);
    expect((await user.req('GET', '/api/library/sections')).json().libraries).toEqual([
      { name: 'Movies', kind: 'movie', count: 2 },
      { name: 'TV Shows', kind: 'show', count: 1 },
    ]);
    const movies = (await user.req('GET', '/api/library?library=Movies&sort=title')).json();
    expect(movies.items.map((i: { title: string }) => i.title)).toEqual(['Old Agent Movie', 'Paddington']);
    expect((await user.req('GET', '/api/library?library=Kids%20Movies')).json().total).toBe(0);
  });

  it('monitors what it finds without searching for anything already out', async () => {
    const rows = t.app.ctx.dbHandle.sqlite.prepare('SELECT id, kind, title, monitored FROM monitored ORDER BY title').all() as { id: number; kind: string; title: string; monitored: number }[];
    expect(rows.map((r) => [r.title, r.monitored])).toContainEqual(['Paddington', 0]);
    const bluey = rows.find((r) => r.title === 'Bluey')!;
    expect(bluey.monitored).toBe(1);
    // Episodes that already aired stay as they are; only future ones would be fetched.
    const aired = t.app.ctx.dbHandle.sqlite.prepare("SELECT COUNT(*) AS n FROM monitored_episodes WHERE monitored_id = ? AND monitored = 1 AND air_date <= date('now')").get(bluey.id) as { n: number };
    expect(aired.n).toBe(0);
    expect(t.librarySync.status.autoMonitored).toBe(rows.length);

    // Removed by hand: the next sync leaves it alone.
    await owner.req('DELETE', `/api/monitored/${bluey.id}`);
    await t.librarySync.run();
    expect(t.app.ctx.dbHandle.sqlite.prepare("SELECT COUNT(*) AS n FROM monitored WHERE title = 'Bluey'").get()).toEqual({ n: 0 });
  });

  it('can be told not to monitor what it finds', async () => {
    t.app.ctx.dbHandle.sqlite.prepare('DELETE FROM monitored').run();
    await owner.req('PUT', '/api/settings/library', { autoMonitor: 'off' });
    await t.librarySync.run();
    expect(t.app.ctx.dbHandle.sqlite.prepare('SELECT COUNT(*) AS n FROM monitored').get()).toEqual({ n: 0 });
  });

  it('reads play counts and filters by watched', async () => {
    const watched = (await owner.req('GET', '/api/library?watched=watched')).json();
    // A show counts as watched once every episode has been played.
    expect(watched.items.map((i: { title: string }) => i.title)).toEqual(['Paddington']);
    expect(watched.items.find((i: { title: string }) => i.title === 'Paddington')).toMatchObject({ viewCount: 3, lastViewedAt: 1720000000000 });
    expect((await owner.req('GET', '/api/library?watched=unwatched')).json().total).toBe(2);
    const m = (await owner.req('GET', '/api/media/movie/116149')).json();
    expect(m.watch).toEqual({ viewCount: 3, lastViewedAt: 1720000000000 });
    // The cast comes in billing order; a show's lists each person's episodes.
    expect(m.cast).toEqual([
      { id: 1, name: 'Ben Whishaw', character: 'Paddington (voice)', profilePath: '/ben.jpg' },
      { id: 2, name: 'Hugh Bonneville', character: 'Henry Brown', profilePath: null },
    ]);
    expect((await owner.req('GET', '/api/media/show/82728')).json().cast).toEqual([{ id: 5, name: 'Dave McCormack', character: 'Bandit (voice)', profilePath: '/dave.jpg', episodes: 150 }]);
    const season = (await owner.req('GET', '/api/media/show/82728/season/1')).json();
    expect(season.episodes.map((e: { viewCount: number | null }) => e.viewCount)).toEqual([1, 0, null]);
  });

  it('keeps a match fixed by hand through the next sync', async () => {
    const lib = (await owner.req('GET', '/api/library?q=old')).json();
    const u = await createUser(owner, 'kid', 'user');
    const c = new Client(t.app);
    await c.login('kid', u.password);
    expect((await c.req('POST', '/api/library/match', { itemIds: lib.items[0].itemIds, tmdbId: 555 })).statusCode).toBe(403);
    const res = await owner.req('POST', '/api/library/match', { itemIds: lib.items[0].itemIds, tmdbId: 555 });
    expect(res.json()).toMatchObject({ kind: 'movie', tmdbId: 555, title: 'Future Film' });
    await t.librarySync.run();
    const after = (await owner.req('GET', '/api/library?q=old')).json();
    expect(after.items[0].tmdbId).toBe(555);
  });

  it('re-points a monitored title at a different TMDB entry', async () => {
    const row = t.app.ctx.dbHandle.sqlite.prepare("SELECT id FROM monitored WHERE title = 'Paddington'").get() as { id: number };
    const res = await owner.req('POST', `/api/monitored/${row.id}/match`, { tmdbId: 555 });
    expect(res.json()).toMatchObject({ tmdbId: 555, title: 'Future Film' });
    // Two monitored rows can't point at the same title: one with files on disk blocks the rematch.
    const sql = t.app.ctx.dbHandle.sqlite;
    sql.prepare("UPDATE monitored SET tmdb_id = 116149, file_path = '/media/Paddington.mkv' WHERE id = ?").run(row.id);
    const other = (await owner.req('POST', '/api/monitored', { kind: 'movie', tmdbId: 555 })).json();
    const blocked = await owner.req('POST', `/api/monitored/${other.id}/match`, { tmdbId: 116149 });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toContain('with its own files');
    // One with nothing on disk (say, added by a request) is folded into the title being fixed.
    sql.prepare('UPDATE monitored SET file_path = NULL, path = NULL WHERE id = ?').run(row.id);
    const merged = await owner.req('POST', `/api/monitored/${other.id}/match`, { tmdbId: 116149 });
    expect(merged.json()).toMatchObject({ id: other.id, tmdbId: 116149 });
    expect(sql.prepare('SELECT id FROM monitored WHERE tmdb_id = 116149').all()).toEqual([{ id: other.id }]);
  });

  it('a second sync replaces, not duplicates, the server contents', async () => {
    await t.librarySync.run();
    expect((await owner.req('GET', '/api/library')).json().total).toBe(3);
  });
});

describe('statuses and details', () => {
  beforeEach(async () => {
    fakeFetch({ ...plexRoutes, ...tmdbRoutes });
    await t.librarySync.run();
  });

  it('marks search results on server, not on server, or not available', async () => {
    const res = (await owner.req('GET', '/api/search?q=paddington')).json();
    const status = Object.fromEntries(res.results.map((r: { title: string; availability: { status: string } }) => [r.title, r.availability.status]));
    expect(status).toEqual({ Paddington: 'on_server', 'Future Film': 'not_available', 'Not Here': 'not_on_server' });
    expect(res.library[0].title).toBe('Paddington');
  });

  it('finds titles despite a typo, in the library and on TMDB', async () => {
    const { calls } = fakeFetch({
      ...plexRoutes,
      ...tmdbRoutes,
      // Like TMDB: whole words and word starts only, so the typo itself finds nothing.
      'https://api.themoviedb.org/3/search/multi': (url: URL) => {
        const q = url.searchParams.get('query')!.toLowerCase();
        const all = [
          { id: 116149, media_type: 'movie', title: 'Paddington', release_date: '2014-11-28', popularity: 50 },
          { id: 125935, media_type: 'tv', name: 'Abbott Elementary', first_air_date: '2021-12-07', popularity: 90 },
          { id: 1, media_type: 'tv', name: 'Abby Hatcher', first_air_date: '2019-01-01', popularity: 10 },
        ];
        const results = all.filter((r) => q.split(' ').every((w) => (r.title ?? r.name)!.toLowerCase().split(' ').some((tw) => tw.startsWith(w))));
        return { page: 1, total_pages: results.length ? 1 : 0, total_results: results.length, results };
      },
    });
    const typo = (await owner.req('GET', '/api/search?q=abbot elmentary')).json();
    expect(typo.results.map((r: { title: string }) => r.title)).toEqual(['Abbott Elementary']);
    expect(typo.fuzzy).toBe(true);
    expect(calls.filter((c) => c.includes('/search/multi')).length).toBeLessThanOrEqual(4);

    const local = (await owner.req('GET', '/api/search?q=padingtn')).json();
    expect(local.library.map((r: { title: string }) => r.title)).toEqual(['Paddington']);
    expect(local.results.map((r: { title: string }) => r.title)).toContain('Paddington');
    expect(local.fuzzy).toBe(true);

    // An exact hit isn't flagged as a guess, and nothing unrelated is mixed in.
    const exact = (await owner.req('GET', '/api/search?q=paddington')).json();
    expect(exact.fuzzy).toBe(false);
    expect(exact.library.map((r: { title: string }) => r.title)).toEqual(['Paddington']);
  });

  it('returns movie details with trailer, release dates and collection', async () => {
    const m = (await owner.req('GET', '/api/media/movie/116149')).json();
    expect(m).toMatchObject({
      title: 'Paddington',
      trailerKey: 'trailer1234',
      digitalRelease: '2015-04-28',
      availability: { status: 'on_server', resolution: '1080p', servers: ['plex'] },
      collection: { id: 1, name: 'Paddington Collection' },
      genres: ['Family'],
    });
  });

  it('marks a show partial when aired episodes are missing, with per-episode status', async () => {
    const s = (await owner.req('GET', '/api/media/show/82728')).json();
    expect(s.availability.status).toBe('partial');
    expect(s.seasons[0]).toMatchObject({ seasonNumber: 1, episodeCount: 3, onServer: 2 });
    const season = (await owner.req('GET', '/api/media/show/82728/season/1')).json();
    expect(season.episodes.map((e: { onServer: boolean }) => e.onServer)).toEqual([true, true, false]);
  });

  it('shows a cast member’s bio and other work, with what is on the server', async () => {
    const u = await createUser(owner, 'fan', 'user');
    const c = new Client(t.app);
    await c.login('fan', u.password);
    const res = await c.req('GET', '/api/people/1');
    expect(res.statusCode).toBe(200);
    const p = res.json();
    expect(p).toMatchObject({ name: 'Ben Whishaw', biography: 'An English actor.', birthday: '1980-10-14', department: 'Acting', imdbId: 'nm0924210' });
    // One card per title, roles joined, undated titles first then newest; talk shows and adult titles left out.
    const brief = (x: { title: string; role: string | null; episodes: number | null; availability: { status: string } }) => [x.title, x.role, x.episodes, x.availability.status];
    expect(p.cast.map(brief)).toEqual([
      ['Untitled Sequel', 'Paddington (voice)', null, 'not_available'],
      ['Bluey', 'Guest', 2, 'on_server'],
      ['Paddington', 'Paddington (voice) / Narrator', null, 'on_server'],
      ['Not Here', 'Q', null, 'not_on_server'],
    ]);
    expect(p.crew.map(brief)).toEqual([['Future Film', 'Producer', null, 'not_available']]);
    expect(p.knownFor.map((x: { title: string }) => x.title)).toEqual(['Not Here', 'Paddington', 'Bluey', 'Untitled Sequel']);
    expect((await c.req('GET', '/api/people/abc')).statusCode).toBe(400);
  });

  it('lets regular users browse but not trigger a sync', async () => {
    const u = await createUser(owner, 'kid', 'user');
    const c = new Client(t.app);
    await c.login('kid', u.password);
    expect((await c.req('GET', '/api/library')).statusCode).toBe(200);
    expect((await c.req('POST', '/api/library/sync')).statusCode).toBe(403);
  });
});

describe('Plex and Jellyfin together', () => {
  it('merges the same title from both servers and combines episodes', async () => {
    await owner.req('PUT', '/api/settings/jellyfin', { enabled: true, url: JELLYFIN, apiKey: 'jf-key' });
    const { fn } = fakeFetch({ ...plexRoutes, ...jellyfinRoutes, ...tmdbRoutes });
    await t.librarySync.run();
    expect(t.librarySync.status.results.jellyfin).toEqual({ ok: true, movies: 1, shows: 1, episodes: 1 });
    const lib = (await owner.req('GET', '/api/library?q=paddington')).json();
    expect(lib.total).toBe(1);
    // The same file on both servers counts once: the bigger report, not the two added up.
    expect(lib.items[0]).toMatchObject({ resolution: '2160p', servers: expect.arrayContaining(['plex', 'jellyfin']), sizeBytes: 2_100_000_000 });
    const show = (await owner.req('GET', '/api/media/show/82728')).json();
    expect(show.availability.status).toBe('on_server');
    // Plex has episodes 1 and 2, Jellyfin episode 3: the season adds up all three.
    expect(show.seasons[0].sizeBytes).toBe(1_200_000_000);
    const jfCall = fn.mock.calls.find(([u]) => String(u).startsWith(JELLYFIN));
    expect(String(jfCall![0])).not.toContain('jf-key');
  });
});

describe('BingeBandit', () => {
  beforeEach(async () => {
    await owner.req('PUT', '/api/settings/plex', { enabled: false });
    await owner.req('PUT', '/api/settings/bingebandit', { enabled: true, url: BINGEBANDIT, apiKey: 'bb_secret' });
  });

  it('tests the connection with the key in a header', async () => {
    const { fn } = fakeFetch(bingeBanditRoutes);
    expect((await owner.req('POST', '/api/integrations/bingebandit/test')).json()).toEqual({ ok: true, message: 'Connected to Den (BingeBandit 1.8.0)' });
    expect(t.app.ctx.settings.get('bingebandit').name).toBe('Den');
    const me = fn.mock.calls.find(([u]) => String(u).endsWith('/api/me'))!;
    expect(String(me[0])).not.toContain('bb_secret');
    expect((me[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer bb_secret' });
  });

  it("warns when the key isn't an admin's", async () => {
    fakeFetch({ ...bingeBanditRoutes, [`${BINGEBANDIT}/api/me`]: () => ({ id: 2, username: 'kid', isAdmin: false }) });
    const r = (await owner.req('POST', '/api/integrations/bingebandit/test')).json();
    expect(r.ok).toBe(true);
    expect(r.message).toContain("kid isn't an admin there");
  });

  it('syncs movies and shows with episodes, quality, plays, labels and library', async () => {
    fakeFetch({ ...bingeBanditRoutes, ...tmdbRoutes });
    await t.librarySync.run();
    expect(t.librarySync.status.results.bingebandit).toEqual({ ok: true, movies: 1, shows: 1, episodes: 2 });
    const movie = (await owner.req('GET', '/api/media/movie/116149')).json();
    // Older BingeBandit: the size comes from the title's own page.
    expect(movie.availability).toMatchObject({ status: 'on_server', resolution: '1080p', servers: ['bingebandit'], sizeBytes: 1_400_000_000 });
    expect(movie.watch).toMatchObject({ viewCount: 1, lastViewedAt: 1720000000 * 1000 });
    const rows = t.app.ctx.dbHandle.sqlite.prepare("select external_key, library, labels, added_at from library_items where server = 'bingebandit' order by external_key").all();
    expect(rows).toEqual([
      { external_key: '100', library: 'Movies', labels: '["Kids"]', added_at: 1700000000 * 1000 },
      // The newest episode's date, so new episodes reach Recently added.
      { external_key: '200', library: 'Kids TV', labels: null, added_at: 1730000000 * 1000 },
    ]);
    const eps = t.app.ctx.dbHandle.sqlite.prepare('select season, episode, resolution, view_count from library_episodes order by episode').all();
    expect(eps).toEqual([
      { season: 1, episode: 1, resolution: '2160p', view_count: 1 },
      { season: 1, episode: 2, resolution: '720p', view_count: 0 },
    ]);
  });

  it('asks for a scan after an import and pushes posters', async () => {
    const { fn } = fakeFetch({ ...bingeBanditRoutes, ...tmdbRoutes });
    await t.librarySync.run();
    await refreshMediaServers(t.app.ctx);
    expect(fn.mock.calls.some(([u, init]) => String(u) === `${BINGEBANDIT}/api/admin/scan` && init?.method === 'POST')).toBe(true);
    const r = (await owner.req('POST', '/api/posters/movie/116149', { value: '/new.jpg' })).json();
    expect(r.servers).toEqual([{ server: 'bingebandit', ok: true }]);
    const put = fn.mock.calls.find(([u]) => String(u) === `${BINGEBANDIT}/api/admin/items/100/artwork`)!;
    expect(JSON.parse(String(put[1]!.body))).toEqual({ type: 'poster', url: 'https://image.tmdb.org/t/p/original/new.jpg' });
  });
});

describe('library posters', () => {
  it('fills details for every title in one run, and one failing title holds up nothing', async () => {
    for (let id = 1000; id < 1260; id++) ensureMedia(t.app.ctx, 'movie', id, { title: `Movie ${id}` });
    fakeFetch({
      'https://api.themoviedb.org/3/movie/': (url) => {
        const id = Number(url.pathname.split('/').pop());
        if (id === 1000) return new Response('busy', { status: 500 });
        return { id, title: `Movie ${id}`, overview: '', release_date: '2020-01-01', runtime: 90, status: 'Released', poster_path: `/${id}.jpg`, backdrop_path: null, vote_average: 6, genres: [], imdb_id: null };
      },
    });
    expect(await t.librarySync.backfillMetadata()).toBe(259);
    const lib = t.app.ctx.dbHandle.sqlite.prepare('select tmdb_id, poster_path from media where poster_path is null').all();
    expect(lib).toEqual([{ tmdb_id: 1000, poster_path: null }]);
  });
});

describe('Jellyfin resolution', () => {
  it('counts the width, so widescreen 1080p and cropped 720p films are not taken for lower', async () => {
    const { JellyfinClient } = await import('../src/server/integrations/jellyfin.js');
    const video = (Width: number, Height: number) => [{ Type: 'Video', Width, Height }];
    fakeFetch({
      [`${JELLYFIN}/Users`]: () => [],
      [`${JELLYFIN}/Items`]: (url: URL) =>
        url.searchParams.get('IncludeItemTypes') === 'Episode'
          ? { Items: [] }
          : {
              Items: [
                { Id: 'a', Type: 'Movie', Name: 'Scope 1080p', MediaStreams: video(1920, 800) },
                { Id: 'b', Type: 'Movie', Name: 'Scope 720p', MediaStreams: video(1280, 536) },
                { Id: 'c', Type: 'Movie', Name: 'DVD', MediaStreams: video(720, 480) },
                { Id: 'd', Type: 'Movie', Name: 'Scope 4K', MediaStreams: video(3840, 1600) },
              ],
            },
    });
    const items = await new JellyfinClient(JELLYFIN, 'k').fetchLibrary();
    expect(items.map((i) => [i.title, i.resolution])).toEqual([
      ['Scope 1080p', '1080p'],
      ['Scope 720p', '720p'],
      ['DVD', 'SD'],
      ['Scope 4K', '2160p'],
    ]);
  });
});

describe('titles the server left unmatched', () => {
  const routes = {
    ...plexRoutes,
    ...tmdbRoutes,
    [`${PLEX}/library/sections/1/all`]: () => ({
      MediaContainer: {
        Metadata: [
          { ratingKey: '30', type: 'movie', title: 'Dry', year: 2021, Media: [{ videoResolution: '1080' }] },
          { ratingKey: '31', type: 'movie', title: "I'll Be Watching", year: 2018, Media: [{ videoResolution: '1080' }] },
          { ratingKey: '32', type: 'movie', title: 'Home Video', year: 2010, Media: [{ videoResolution: '720' }] },
        ],
      },
    }),
    'https://api.themoviedb.org/3/search/movie': (url: URL) =>
      ({
        Dry: { results: [{ id: 4001, title: 'Dry', release_date: '1990-01-01' }, { id: 4002, title: 'Dry', release_date: '2022-03-01' }, { id: 4003, title: 'Dry Spell', release_date: '2021-01-01' }] },
        "I'll Be Watching": { results: [{ id: 5001, title: "I'll Be Watching", release_date: '2023-01-01' }] },
      })[url.searchParams.get('query') ?? ''] ?? { results: [] },
    [`${PLEX}/library/metadata/32`]: () => ({
      MediaContainer: {
        Metadata: [{ ratingKey: '32', Media: [{ videoResolution: '720', width: 1280, height: 720, videoCodec: 'h264', audioCodec: 'aac', audioChannels: 2, bitrate: 4000, container: 'mp4', Part: [{ file: '/media/Movies/Home Video (2010)/Home Video.mp4', size: 1234567890, duration: 5_400_000 }] }] }],
      },
    }),
  };

  beforeEach(async () => {
    fakeFetch(routes);
    await t.librarySync.run();
  });

  it('matches them on TMDB by title, allowing a year either way, and only when sure', async () => {
    const lib = (await owner.req('GET', '/api/library?kind=movie&sort=title')).json();
    const byTitle = Object.fromEntries(lib.items.map((i: { title: string; tmdbId: number | null }) => [i.title, i.tmdbId]));
    // 2021 on Plex, 2022 on TMDB: close enough, and "Dry Spell" and the 1990 film are not it.
    expect(byTitle.Dry).toBe(4002);
    // Five years out is a different film.
    expect(byTitle["I'll Be Watching"]).toBeNull();
    expect(byTitle['Home Video']).toBeNull();
  });

  it('opens an unmatched title with its server details, and its files for managers only', async () => {
    const lib = (await owner.req('GET', '/api/library?q=home')).json();
    const id = lib.items[0].itemIds[0];
    const item = (await owner.req('GET', `/api/library/items/${id}`)).json();
    expect(item).toMatchObject({ kind: 'movie', tmdbId: null, title: 'Home Video', year: 2010, resolution: '720p', copies: [{ server: 'plex', library: 'Movies' }] });

    const files = (await owner.req('GET', `/api/library/items/${id}/files`)).json();
    expect(files.servers).toEqual([
      {
        itemId: id,
        server: 'plex',
        error: null,
        files: [expect.objectContaining({ path: '/media/Movies/Home Video (2010)/Home Video.mp4', size: 1234567890, resolution: '720p', videoCodec: 'h264', audioChannels: 2, durationMin: 90, container: 'mp4' })],
      },
    ]);

    const u = await createUser(owner, 'viewer', 'user');
    const c = new Client(t.app);
    await c.login('viewer', u.password);
    expect((await c.req('GET', `/api/library/items/${id}`)).statusCode).toBe(200);
    expect((await c.req('GET', `/api/library/items/${id}/files`)).statusCode).toBe(403);
    // A kids profile can't open a title with no age rating.
    await owner.req('PATCH', `/api/users/${u.id}`, { maxAge: 9 });
    expect((await c.req('GET', `/api/library/items/${id}`)).statusCode).toBe(404);
    expect((await owner.req('GET', '/api/library/items/99999')).statusCode).toBe(404);
  });
});
