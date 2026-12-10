import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, createUser, makeApp, setupOwner } from './helpers.js';
import { BINGEBANDIT, bingeBanditCollections, bingeBanditFiles, bingeBanditRoutes, fakeFetch, tmdbRoutes } from './fakes.js';

let t: Awaited<ReturnType<typeof makeApp>>;
let owner: Client;
beforeEach(async () => {
  t = await makeApp();
  owner = await setupOwner(t.app);
  await owner.req('PUT', '/api/settings/bingebandit', { enabled: true, url: BINGEBANDIT, apiKey: 'bb_secret' });
  await owner.req('PUT', '/api/settings/metadata', { tmdbApiKey: 'tmdb-key' });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await t.close();
});

describe('BingeBandit library quality', () => {
  it('reads every file once from the admin file list instead of opening each title', async () => {
    const { calls } = fakeFetch({ ...bingeBanditRoutes, ...bingeBanditFiles, ...tmdbRoutes });
    await t.librarySync.run();
    expect(t.librarySync.status.results.bingebandit).toMatchObject({ ok: true, movies: 1, episodes: 2 });
    expect((await owner.req('GET', '/api/media/movie/116149')).json().availability.resolution).toBe('1080p');
    const eps = t.app.ctx.dbHandle.sqlite.prepare('select episode, resolution, size_bytes from library_episodes order by episode').all();
    expect(eps).toEqual([
      { episode: 1, resolution: '2160p', size_bytes: 600_000_000 },
      // This BingeBandit didn't say how big the file is.
      { episode: 2, resolution: '720p', size_bytes: null },
    ]);
    const sizes = (await owner.req('GET', '/api/library?sort=size')).json().items.map((i: { title: string; sizeBytes: number }) => [i.title, i.sizeBytes]);
    expect(sizes).toEqual([
      ['Paddington', 1_500_000_000],
      ['Bluey', 600_000_000],
    ]);
    // Seasons are still read for episode names and plays, but no movie or episode page is.
    expect(calls.filter((u) => /\/api\/items\/(100|202|203)$/.test(new URL(u).pathname))).toEqual([]);
  });
});

describe('BingeBandit collections', () => {
  const sync = async (routes: Record<string, (url: URL, init?: RequestInit) => unknown>) => {
    const f = fakeFetch({ ...bingeBanditRoutes, ...bingeBanditFiles, ...tmdbRoutes, ...routes });
    await t.librarySync.run();
    return f;
  };

  it('imports hand-picked collections to sync back, and smart ones as copies', async () => {
    const bb = bingeBanditCollections(
      [
        { id: 5, libraryId: 1, name: 'Bears', overview: 'Ursine films', mode: '', poster: '/api/images/tmdb/bears.jpg' },
        { id: 6, libraryId: 1, name: 'Kids picks', overview: '', mode: '', labelRule: 'Kids' },
        { id: 7, libraryId: 2, name: 'Empty', overview: '', mode: '' },
      ],
      { 5: [100], 6: [100] },
    );
    await sync(bb.routes);
    expect((await owner.req('POST', '/api/collections/import', { server: 'bingebandit' })).json()).toEqual({ imported: 2, updated: 0, merged: 0 });
    const cols = (await owner.req('GET', '/api/collections')).json() as { name: string; source: string; poster: string; library: string; syncBingebandit: boolean; description: string | null }[];
    const bears = cols.find((c) => c.name === 'Bears')!;
    expect(bears).toMatchObject({ source: 'bingebandit', poster: 'bingebandit:/api/images/tmdb/bears.jpg', library: 'Movies', syncBingebandit: true, description: 'Ursine films' });
    expect(cols.find((c) => c.name === 'Kids picks')).toMatchObject({ syncBingebandit: false });
    // Importing again updates instead of copying.
    expect((await owner.req('POST', '/api/collections/import', { server: 'bingebandit' })).json()).toEqual({ imported: 0, updated: 2, merged: 0 });

    // The cover shows through the image proxy, and only image paths of that shape are fetched.
    const img = await owner.req('GET', `/api/images?src=${encodeURIComponent('bingebandit:/api/images/tmdb/bears.jpg')}`);
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    for (const src of ['bingebandit:/api/images/tmdb/../admin/users', 'bingebandit:/api/admin/users']) {
      expect((await owner.req('GET', `/api/images?src=${encodeURIComponent(src)}`)).statusCode).toBe(400);
    }
  });

  it('joins an import to the collection of the same name instead of copying it', async () => {
    const bb = bingeBanditCollections([{ id: 5, libraryId: 1, name: 'Bears', overview: 'Ursine films', mode: '', poster: '/api/images/tmdb/bears.jpg' }], { 5: [100] });
    await sync(bb.routes);
    const mine = (await owner.req('POST', '/api/collections', { name: 'bears!', items: [{ kind: 'movie', tmdbId: 555 }] })).json();
    expect((await owner.req('POST', '/api/collections/import', { server: 'bingebandit' })).json()).toEqual({ imported: 0, updated: 1, merged: 0 });
    const cols = (await owner.req('GET', '/api/collections')).json() as { id: number; name: string }[];
    expect(cols.map((c) => c.name)).toEqual(['bears!']);
    const one = (await owner.req('GET', `/api/collections/${mine.id}`)).json();
    // Cinemask's name and titles stay, BingeBandit's titles and cover join, and it now syncs there.
    expect(one).toMatchObject({ source: 'manual', syncBingebandit: true, bingebanditIds: '[5]', library: 'Movies', description: 'Ursine films', poster: 'bingebandit:/api/images/tmdb/bears.jpg' });
    expect(one.items.map((i: { tmdbId: number }) => i.tmdbId)).toEqual([555, 116149]);
  });

  it('merges copies of one collection from every server into one that keeps all the links', async () => {
    const db = t.app.ctx.dbHandle.sqlite;
    const add = db.prepare(`INSERT INTO collections (name, source, source_id, poster, library, sync_plex, sync_jellyfin, sync_bingebandit, plex_key, jellyfin_id, bingebandit_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`);
    const item = db.prepare(`INSERT INTO collection_items (collection_id, kind, tmdb_id, title, position) VALUES (?, 'movie', ?, 'T', ?)`);
    const plex = Number(add.run('Alien Collection', 'plex', '900', 'plex:/library/metadata/900/thumb/1', 'Movies', 1, 0, 0, '900', null, null).lastInsertRowid);
    const jf = Number(add.run('Alien collection', 'jellyfin', 'abc', 'jellyfin:/Items/abc/Images/Primary', null, 0, 1, 0, null, 'abc', null).lastInsertRowid);
    const bbCol = Number(add.run('Alien Collection', 'bingebandit', '8', 'bingebandit:/api/images/tmdb/alien.jpg', 'Movies', 0, 0, 1, null, null, '[8]').lastInsertRowid);
    const kids = Number(add.run('Alien Collection', 'plex', '901', null, 'Kids Movies', 1, 0, 0, '901', null, null).lastInsertRowid);
    item.run(plex, 1, 0);
    item.run(plex, 2, 1);
    item.run(jf, 2, 0);
    item.run(jf, 3, 1);
    item.run(bbCol, 4, 0);
    const { mergeDuplicateCollections } = await import('../src/server/collections/service.js');
    expect(mergeDuplicateCollections(t.app.ctx)).toBe(2);
    const cols = (await owner.req('GET', '/api/collections')).json() as { id: number; library: string }[];
    // Kids Movies keeps its own; everything else became the BingeBandit one, linked to all three servers.
    expect(cols.map((c) => c.id).sort()).toEqual([bbCol, kids].sort());
    const one = (await owner.req('GET', `/api/collections/${bbCol}`)).json();
    expect(one).toMatchObject({ plexKey: '900', jellyfinId: 'abc', bingebanditIds: '[8]', syncPlex: true, syncJellyfin: true, syncBingebandit: true, library: 'Movies' });
    expect(one.items.map((i: { tmdbId: number }) => i.tmdbId).sort()).toEqual([1, 2, 3, 4]);
    expect(mergeDuplicateCollections(t.app.ctx)).toBe(0);
  });

  it('skips servers that are switched off when pushing, without recording an error', async () => {
    const bb = bingeBanditCollections();
    await sync(bb.routes);
    const col = (await owner.req('POST', '/api/collections', { name: 'Bears', syncPlex: true, syncJellyfin: true, syncBingebandit: true, items: [{ kind: 'movie', tmdbId: 116149 }] })).json();
    const pushed = (await owner.req('POST', `/api/collections/${col.id}/push`, {})).json();
    expect(pushed.bingebandit).toMatchObject({ added: 1 });
    expect(pushed.plex).toBeUndefined();
    expect((await owner.req('GET', `/api/collections/${col.id}`)).json().lastError).toBeNull();
  });

  it('pushes a collection with its cover, then renames it and takes titles out', async () => {
    const bb = bingeBanditCollections();
    const { fn } = await sync(bb.routes);
    const col = (
      await owner.req('POST', '/api/collections', { name: 'Bears', description: 'Ursine films', poster: '/bears.jpg', syncBingebandit: true, items: [{ kind: 'movie', tmdbId: 116149 }, { kind: 'movie', tmdbId: 555 }] })
    ).json();
    const pushed = (await owner.req('POST', `/api/collections/${col.id}/push`, {})).json();
    expect(pushed.bingebandit).toEqual({ added: 1, removed: 0, notOnServer: 1 });
    const made = bb.cols.find((c) => c.name === 'Bears')!;
    expect(made).toMatchObject({ libraryId: 1, poster: 'https://image.tmdb.org/t/p/original/bears.jpg' });
    expect([...made.members]).toEqual([100]);
    expect(JSON.parse(t.app.ctx.dbHandle.sqlite.prepare('select bingebandit_ids from collections where id = ?').pluck().get(col.id) as string)).toEqual([made.id]);

    // Renamed here: renamed there, keeping the same BingeBandit collection.
    await owner.req('PUT', `/api/collections/${col.id}`, { name: 'Bear films' });
    await owner.req('POST', `/api/collections/${col.id}/push`, {});
    expect(made).toMatchObject({ name: 'Bear films', overview: 'Ursine films' });
    expect(bb.cols).toHaveLength(1);

    // A title taken out here leaves the BingeBandit collection too, and its other collections stay.
    bb.cols.push({ id: 9, libraryId: 1, name: 'Favourites', overview: '', mode: '', members: new Set([100]) });
    await owner.req('DELETE', `/api/collections/${col.id}/items/movie/116149`);
    const r = (await owner.req('POST', `/api/collections/${col.id}/push`, {})).json();
    expect(r.bingebandit).toMatchObject({ removed: 1 });
    expect([...made.members]).toEqual([]);
    expect([...bb.cols.find((c) => c.id === 9)!.members]).toEqual([100]);
    expect(fn.mock.calls.some(([u]) => String(u).includes('bb_secret'))).toBe(false);
  });

  it("leaves a BingeBandit smart collection of the same name alone", async () => {
    const bb = bingeBanditCollections([{ id: 5, libraryId: 1, name: 'Bears', overview: '', mode: '', labelRule: 'Bears' }]);
    await sync(bb.routes);
    const col = (await owner.req('POST', '/api/collections', { name: 'Bears', syncBingebandit: true, items: [{ kind: 'movie', tmdbId: 116149 }] })).json();
    const res = await owner.req('POST', `/api/collections/${col.id}/push`, {});
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain('picks its titles by rules or a list');
  });
});

describe('BingeBandit library folders', () => {
  it("finds BingeBandit's libraries on Cinemask's side to add as folders", async () => {
    // Cinemask sees the share at <dir>/media; BingeBandit at /media.
    const media = path.join(t.dir, 'media');
    for (const d of ['Movies', 'Kids Movies', 'TV', 'Kids TV']) fs.mkdirSync(path.join(media, d), { recursive: true });
    await owner.req('PUT', '/api/settings/media', { moviesPath: path.join(media, 'Movies'), tvPath: path.join(media, 'TV') });
    fakeFetch({
      ...bingeBanditRoutes,
      [`${BINGEBANDIT}/api/libraries`]: () => [
        { id: 1, name: 'Movies', kind: 'movies', paths: ['/media/Movies'] },
        { id: 2, name: 'Kids Movies', kind: 'movies', paths: ['/media/Kids Movies'] },
        { id: 3, name: 'Kids TV', kind: 'shows', paths: ['/media/Kids TV'] },
        { id: 4, name: '4K', kind: 'movies', paths: ['/mnt/4k'] },
        { id: 5, name: 'Music', kind: 'music', paths: ['/media/Music'] },
      ],
    });
    const user = await createUser(owner, 'mgr', 'manager');
    const mgr = new Client(t.app);
    await mgr.login('mgr', user.password);
    expect((await mgr.req('GET', '/api/root-folders/bingebandit')).statusCode).toBe(403);
    const { folders } = (await owner.req('GET', '/api/root-folders/bingebandit')).json();
    expect(folders).toEqual([
      { id: '', name: 'Movies', kind: 'movie', bingePath: '/media/Movies', path: path.join(media, 'Movies'), existing: 'Movies' },
      { id: 'kids-movies', name: 'Kids Movies', kind: 'movie', bingePath: '/media/Kids Movies', path: path.join(media, 'Kids Movies'), existing: null },
      { id: 'kids-tv', name: 'Kids TV', kind: 'show', bingePath: '/media/Kids TV', path: path.join(media, 'Kids TV'), existing: null },
      { id: '4k', name: '4K', kind: 'movie', bingePath: '/mnt/4k', path: null, existing: null },
    ]);
  });

  it("says when the key can't see BingeBandit's folders", async () => {
    fakeFetch(bingeBanditRoutes);
    const res = await owner.req('GET', '/api/root-folders/bingebandit');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/admin/);
  });

  it('follows a title BingeBandit moved to another library, and upgrades land there', async () => {
    const media = path.join(t.dir, 'media');
    const movies = path.join(media, 'Movies');
    const kids = path.join(media, 'Kids Movies');
    fs.mkdirSync(movies, { recursive: true });
    fs.mkdirSync(kids, { recursive: true });
    await owner.req('PUT', '/api/settings/media', { moviesPath: movies, extraFolders: [{ id: 'kids-movies', name: 'Kids Movies', kind: 'movie', path: kids, category: '' }] });
    fakeFetch({ ...bingeBanditRoutes, ...bingeBanditFiles, ...tmdbRoutes });
    const old = path.join(movies, 'Paddington (2014)');
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, 'paddington.mkv'), 'movie');
    const m = (await owner.req('POST', '/api/monitored', { kind: 'movie', tmdbId: 116149, search: false })).json();
    await owner.req('POST', `/api/monitored/${m.id}/scan`);
    // BingeBandit's Move to library puts the folder under Kids Movies.
    fs.renameSync(old, path.join(kids, 'Paddington (2014)'));
    await t.librarySync.run();
    const row = t.app.ctx.dbHandle.sqlite.prepare('SELECT root_id AS root, path, file_path AS file FROM monitored WHERE id = ?').get(m.id);
    expect(row).toEqual({ root: 'kids-movies', path: path.join(kids, 'Paddington (2014)'), file: path.join(kids, 'Paddington (2014)', 'paddington.mkv') });
  });
});
