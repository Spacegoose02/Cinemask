import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultProfileId } from '../src/server/arr/profiles.js';
import { theaterCopyOf } from '../src/server/arr/theater.js';
import { monitored } from '../src/server/db/schema.js';
import { Client, makeApp, setupOwner } from './helpers.js';
import { BINGEBANDIT, bingeBanditFiles, bingeBanditRoutes, fakeFetch, JELLYFIN, jellyfinRoutes, PLEX, plexRoutes, tmdbRoutes } from './fakes.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let owner: Client;
beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t.app);
  await owner.req('PUT', '/api/settings/metadata', { tmdbApiKey: 'tmdb-key' });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

/** Paddington (TMDB 116149) as Cinemask downloaded it. */
const addPaddington = (fileRelease: string | null, filePath: string | null = '/media/movies/Paddington (2014)/Paddington (2014).mkv') =>
  t.app.ctx.db
    .insert(monitored)
    .values({ kind: 'movie', tmdbId: 116149, title: 'Paddington', year: 2014, profileId: defaultProfileId(t.app.ctx, 'movie'), filePath, fileRelease, fileQuality: 'WEBDL-1080p', addedAt: Date.now() })
    .returning()
    .get();

describe('Theater copies', () => {
  it('tells CAM and telesync files from real releases', () => {
    expect(theaterCopyOf('Avengers.Doomsday.2026.TELESYNC.x264-GRP', null)).toBe('telesync');
    expect(theaterCopyOf('Avengers Doomsday 2026 HDCAM 720p', null)).toBe('cam');
    expect(theaterCopyOf(null, '/movies/Avengers Doomsday (2026)/Avengers.Doomsday.2026.HDTS.1080p.mkv')).toBe('telesync');
    expect(theaterCopyOf('Avengers.Doomsday.2026.1080p.WEB-DL.DDP5.1-GRP', null)).toBeNull();
    // A title with the word in it isn't one.
    expect(theaterCopyOf('TS.Spivet.2013.1080p.BluRay', null)).toBeNull();
  });

  it('labels the movie in BingeBandit with an edition, and takes both off once a real release replaces it', async () => {
    await owner.req('PUT', '/api/settings/bingebandit', { enabled: true, url: BINGEBANDIT, apiKey: 'bb_secret' });
    const puts: { path: string; body: Record<string, unknown> }[] = [];
    let current: Record<string, unknown> = { id: 100, kind: 'movie', title: 'Paddington', sortTitle: 'Paddington', year: 2014, tmdbId: 116149, addedAt: 1700000000, labels: ['Kids'], overview: 'A bear.', rating: 7.3, locked: ['title'], genres: ['Family'] };
    const routes = {
      ...bingeBanditRoutes,
      ...bingeBanditFiles,
      ...tmdbRoutes,
      [`${BINGEBANDIT}/api/libraries/1/items`]: () => ({ items: [current], total: 1 }),
      [`${BINGEBANDIT}/api/items/100`]: () => ({ item: current }),
      [`${BINGEBANDIT}/api/admin/items/100`]: (url: URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        puts.push({ path: url.pathname, body });
        current = { ...current, ...body };
        return new Response(null, { status: 204 });
      },
    };
    fakeFetch(routes);
    const row = addPaddington('Paddington.2014.HDTS.x264-GRP');
    await t.librarySync.run();
    expect(puts).toHaveLength(1);
    // Everything else BingeBandit has is sent back as it was.
    expect(puts[0]!.body).toMatchObject({ title: 'Paddington', overview: 'A bear.', rating: 7.3, locked: ['title'], genres: ['Family'], labels: ['Kids', 'Theater copy'], edition: 'Theater copy (Telesync)' });

    // Already labelled: the next sync sends nothing.
    await t.librarySync.run();
    expect(puts).toHaveLength(1);

    // A proper release came in.
    t.app.ctx.db.update(monitored).set({ fileRelease: 'Paddington.2014.1080p.BluRay.x264-GRP' }).where(eq(monitored.id, row.id)).run();
    await t.librarySync.run();
    expect(puts).toHaveLength(2);
    expect(puts[1]!.body).toMatchObject({ labels: ['Kids'], edition: '' });
  });

  it('keeps an edition someone typed in BingeBandit', async () => {
    await owner.req('PUT', '/api/settings/bingebandit', { enabled: true, url: BINGEBANDIT, apiKey: 'bb_secret' });
    const puts: Record<string, unknown>[] = [];
    const item = { id: 100, kind: 'movie', title: 'Paddington', year: 2014, tmdbId: 116149, addedAt: 1700000000, edition: 'Extended' };
    fakeFetch({
      ...bingeBanditRoutes,
      ...bingeBanditFiles,
      ...tmdbRoutes,
      [`${BINGEBANDIT}/api/libraries/1/items`]: () => ({ items: [item], total: 1 }),
      [`${BINGEBANDIT}/api/items/100`]: () => ({ item }),
      [`${BINGEBANDIT}/api/admin/items/100`]: (_url: URL, init?: RequestInit) => {
        puts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(null, { status: 204 });
      },
    });
    addPaddington('Paddington.2014.CAM.x264-GRP');
    await t.librarySync.run();
    expect(puts).toEqual([expect.objectContaining({ labels: ['Theater copy'], edition: 'Extended' })]);
  });

  it('labels the movie in Plex, and leaves movies Cinemask has no file for alone', async () => {
    await owner.req('PUT', '/api/settings/plex', { enabled: true, url: PLEX, token: 'plex-token' });
    const labelled: URLSearchParams[] = [];
    fakeFetch({
      ...plexRoutes,
      ...tmdbRoutes,
      [`${PLEX}/library/metadata/10`]: () => ({ MediaContainer: { librarySectionID: 1 } }),
      [`${PLEX}/library/sections/1/all`]: (url: URL, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          labelled.push(url.searchParams);
          return new Response(null, { status: 200 });
        }
        return (plexRoutes[`${PLEX}/library/sections/1/all`] as () => unknown)();
      },
    });
    // No file yet: nothing to say.
    addPaddington(null, null);
    await t.librarySync.run();
    expect(labelled).toEqual([]);

    t.app.ctx.db.update(monitored).set({ filePath: '/media/movies/Paddington.2014.TELESYNC.mkv' }).run();
    await t.librarySync.run();
    expect(labelled).toHaveLength(1);
    expect(Object.fromEntries(labelled[0]!)).toMatchObject({ id: '10', type: '1', 'label[0].tag.tag': 'Theater copy' });
  });

  it('tags the movie in Jellyfin, keeping its other details', async () => {
    await owner.req('PUT', '/api/settings/jellyfin', { enabled: true, url: JELLYFIN, apiKey: 'jf-key' });
    const posts: Record<string, unknown>[] = [];
    fakeFetch({
      ...jellyfinRoutes,
      ...tmdbRoutes,
      [`${JELLYFIN}/Items/m1`]: (_url: URL, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response(null, { status: 204 });
        }
        return { Id: 'm1', Name: 'Paddington', Overview: 'A bear.', Tags: ['Kids'] };
      },
    });
    addPaddington('Paddington.2014.HDCAM.x264-GRP');
    await t.librarySync.run();
    expect(posts).toEqual([{ Id: 'm1', Name: 'Paddington', Overview: 'A bear.', Tags: ['Kids', 'Theater copy'] }]);
  });
});
