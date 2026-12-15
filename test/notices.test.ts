import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rssSync, searchMissing } from '../src/server/arr/rss.js';
import { Client, createUser, makeApp, setupOwner } from './helpers.js';
import { bodyText, fakeFetch, torrentFile, tmdbRoutes } from './fakes.js';

const INDEXER = 'http://indexer.local';
const QBIT = 'http://qbit.local:8080';
const GB = 1024 ** 3;

function torznab(items: { title: string; seeders?: number; size?: number }[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
${items
  .map(
    (i, n) => `<item><title>${i.title}</title><guid>guid-${n}-${i.title}</guid><link>${INDEXER}/dl/${n}</link><size>${i.size ?? 2_000_000_000}</size>
<pubDate>Mon, 01 Jan 2024 00:00:00 +0000</pubDate><enclosure url="${INDEXER}/dl/${n}.torrent" length="${i.size ?? 2_000_000_000}" type="application/x-bittorrent"/>
<torznab:attr name="seeders" value="${i.seeders ?? 20}"/><torznab:attr name="peers" value="25"/></item>`,
  )
  .join('\n')}
</channel></rss>`;
}

interface Notice {
  key: string;
  type: string;
  severity: string;
  title: string;
  scope: string | null;
  message: string;
  monitoredId: number | null;
  sizes: { smallest: number; limit: number | null } | null;
  limitMb: number | null;
  actions: string[];
  dismissed: boolean;
}

describe('notification center', () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  let owner: Client;
  let kid: Client;
  let dl: string;
  const added: string[] = [];

  const indexerReturns = (items: { title: string; seeders?: number; size?: number }[]) =>
    fakeFetch({
      ...tmdbRoutes,
      [`${INDEXER}/api`]: () => new Response(torznab(items)),
      [`${INDEXER}/dl/`]: torrentFile,
      [`${QBIT}/api/v2/auth/login`]: () => new Response('Ok.', { headers: { 'set-cookie': 'SID=abc; path=/' } }),
      [`${QBIT}/api/v2/app/version`]: () => new Response('v5.0.0'),
      [`${QBIT}/api/v2/torrents/add`]: (_u: URL, init?: RequestInit) => {
        added.push(bodyText(init?.body));
        return new Response('Ok.');
      },
      [`${QBIT}/api/v2/torrents/info`]: () => [],
    });

  beforeEach(async () => {
    t = await makeApp();
    owner = await setupOwner(t.app);
    dl = path.join(t.dir, 'downloads');
    fs.mkdirSync(dl, { recursive: true });
    added.length = 0;
    indexerReturns([]);
    await owner.req('PUT', '/api/settings/metadata', { tmdbApiKey: 'k' });
    await owner.req('PUT', '/api/settings/media', { downloadsPath: dl, moviesPath: path.join(t.dir, 'media', 'movies'), tvPath: path.join(t.dir, 'media', 'tv') });
    expect((await owner.req('POST', '/api/indexers', { name: 'Test', type: 'torznab', url: INDEXER, apiKey: 'idx-key' })).statusCode).toBe(200);
    expect((await owner.req('POST', '/api/download-clients', { name: 'qBit', type: 'qbittorrent', url: QBIT, username: 'admin', password: 'pw' })).statusCode).toBe(200);
    const u = await createUser(owner, 'kid', 'user');
    kid = new Client(t.app);
    await kid.login('kid', u.password);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  const notices = async (): Promise<Notice[]> => (await owner.req('GET', '/api/notices')).json().notices;
  const grabbed = () => (t.app.ctx.dbHandle.sqlite.prepare("SELECT title FROM downloads WHERE status != 'held' ORDER BY id").all() as { title: string }[]).map((r) => r.title);

  it('is for managers only', async () => {
    for (const [m, u] of [
      ['GET', '/api/notices'],
      ['GET', '/api/notices/count'],
      ['POST', '/api/notices/dismiss'],
      ['POST', '/api/notices/restore'],
      ['POST', '/api/notices/undo-size-raise/1'],
      ['POST', '/api/notices/undo-lower-quality/1'],
    ] as const) {
      expect((await kid.req(m, u, m === 'GET' ? undefined : { key: 'review' })).statusCode, `${m} ${u}`).toBe(403);
    }
  });

  it('says when every release found is too big, and grabs one anyway when asked', async () => {
    await owner.req('PUT', '/api/settings/downloading', { maxMovieSizeGb: 4, oversize: 'skip', autoRaiseSizeAfter: 0 });
    indexerReturns([
      { title: 'Paddington.2014.1080p.BluRay.x264-BIG', size: 8 * GB },
      { title: 'Paddington.2014.2160p.BluRay.x265-HUGE', size: 20 * GB },
    ]);
    const m = (await owner.req('POST', '/api/monitored', { kind: 'movie', tmdbId: 116149, search: false })).json();
    expect((await owner.req('POST', `/api/monitored/${m.id}/search`, {})).json().grabbed).toBe(0);

    const [n] = await notices();
    expect(n).toMatchObject({ key: `oversize:${m.id}`, type: 'oversize', severity: 'action', title: 'Paddington', sizes: { smallest: 8 * GB, limit: 4 * GB } });
    expect(n!.message).toMatch(/every one is over the 4 GB limit \(smallest: 8 GB\)/);
    expect(n!.actions).toEqual(expect.arrayContaining(['grab_anyway', 'raise_limit']));
    expect((await owner.req('GET', '/api/notices/count')).json()).toEqual({ open: 1, action: 1 });

    // Grab anyway: the best release is sent with its size warning, and the notice goes.
    expect((await kid.req('POST', `/api/monitored/${m.id}/search`, { allowOversize: true })).statusCode).toBe(403);
    expect((await owner.req('POST', `/api/monitored/${m.id}/search`, { allowOversize: true })).json().grabbed).toBe(1);
    expect(grabbed()).toHaveLength(1);
    const sent = (await owner.req('GET', '/api/downloads')).json()[0];
    expect(sent.warning).toMatch(/Bigger than the 4\.0 GB limit/);
    expect((await notices()).filter((x) => x.type === 'oversize')).toEqual([]);
  });

  it('counts a manual search like an automatic one', async () => {
    await owner.req('PUT', '/api/settings/downloading', { maxMovieSizeGb: 4, oversize: 'skip', autoRaiseSizeAfter: 0 });
    indexerReturns([{ title: 'Paddington.2014.1080p.BluRay.x264-BIG', size: 8 * GB }]);
    const m = (await owner.req('POST', '/api/monitored', { kind: 'movie', tmdbId: 116149, search: false })).json();
    expect(await notices()).toEqual([]);
    expect((await owner.req('GET', `/api/monitored/${m.id}/releases`)).json().releases).toHaveLength(1);
    expect((await notices()).find((n) => n.type === 'oversize')).toMatchObject({ monitoredId: m.id, sizes: { smallest: 8 * GB, limit: 4 * GB } });
  });

  it('the hourly missing search gets past titles with nothing wanted, and RSS reports what it had to skip', async () => {
    await owner.req('PUT', '/api/settings/downloading', { maxMovieSizeGb: 4, maxEpisodeSizeGb: 1, oversize: 'skip', autoRaiseSizeAfter: 0 });
    indexerReturns([{ title: 'Paddington.2014.1080p.BluRay.x264-BIG', size: 8 * GB }]);
    // Shows with no episodes to look for, never searched, so always "oldest searched".
    const sqlite = t.app.ctx.dbHandle.sqlite;
    const profile = (sqlite.prepare('SELECT id FROM quality_profiles LIMIT 1').get() as { id: number }).id;
    for (let i = 1; i <= 5; i++) sqlite.prepare("INSERT INTO monitored (kind, tmdb_id, title, profile_id, added_at) VALUES ('show', ?, ?, ?, ?)").run(900000 + i, `Done ${i}`, profile, Date.now());
    const m = (await owner.req('POST', '/api/monitored', { kind: 'movie', tmdbId: 116149, search: false })).json();
    await searchMissing(t.app.ctx, 12, 1);
    expect((await notices()).find((n) => n.type === 'oversize')).toMatchObject({ monitoredId: m.id });

    // RSS: a new episode that's too big shows up as a notice for that episode only.
    const show = (await owner.req('POST', '/api/monitored', { kind: 'show', tmdbId: 82728, search: false })).json();
    indexerReturns([{ title: 'Bluey.S01E02.1080p.WEB-DL-GRP', size: 2.3 * GB }]);
    await rssSync(t.app.ctx);
    expect(grabbed()).toEqual([]);
    const forShow = (await notices()).filter((n) => n.monitoredId === show.id && n.type !== 'partial_season');
    expect(forShow).toEqual([expect.objectContaining({ type: 'oversize', scope: 'S01E02' })]);
  });

  it('raises a show’s limit by itself after searches keep finding only big episodes, and can undo it', async () => {
    await owner.req('PUT', '/api/settings/downloading', { maxEpisodeSizeGb: 1, oversize: 'skip', autoRaiseSizeAfter: 2, autoRaiseMaxEpisodeGb: 10 });
    const m = (await owner.req('POST', '/api/monitored', { kind: 'show', tmdbId: 82728, search: false })).json();
    indexerReturns([{ title: 'Bluey.S01E02.1080p.WEB-DL-GRP', size: 2.3 * GB }]);
    const search = async () => (await owner.req('POST', `/api/monitored/${m.id}/search`, { season: 1, episode: 2 })).json();

    expect((await search()).grabbed).toBe(0);
    expect((await notices()).find((n) => n.type === 'oversize')).toMatchObject({ scope: 'S01E02', monitoredId: m.id });

    // The second search in a row: the limit becomes 2.5 GB (rounded up from 2.3), and it's grabbed.
    const second = await search();
    expect(second.grabbed).toBe(1);
    expect(second.message).toMatch(/size limit was raised to 2\.5 GB/);
    expect(grabbed()).toEqual(['Bluey.S01E02.1080p.WEB-DL-GRP']);
    const raised = (await notices()).find((n) => n.type === 'size_raised')!;
    expect(raised).toMatchObject({ monitoredId: m.id, limitMb: 2560, actions: ['undo_raise'] });
    expect(raised.message).toMatch(/raised to 2\.5 GB per episode/);
    expect((await notices()).find((n) => n.type === 'oversize')).toBeUndefined();

    expect((await owner.req('POST', `/api/notices/undo-size-raise/${m.id}`)).json()).toEqual({ ok: true, maxSizeMb: null });
    const row = t.app.ctx.dbHandle.sqlite.prepare('SELECT max_size_mb, auto_size, size_raised_at FROM monitored WHERE id = ?').get(m.id);
    expect(row).toEqual({ max_size_mb: null, auto_size: 0, size_raised_at: null });
    expect((await owner.req('POST', `/api/notices/undo-size-raise/${m.id}`)).statusCode).toBe(400);
  });

  describe('titles that only exist below their quality profile', () => {
    const hd = () => (t.app.ctx.dbHandle.sqlite.prepare("SELECT id FROM quality_profiles WHERE name = 'HD-1080p'").get() as { id: number }).id;
    const col = (id: number) => t.app.ctx.dbHandle.sqlite.prepare('SELECT low_quality_strikes AS strikes, low_quality_since AS since, lower_quality_at AS at, auto_quality AS auto FROM monitored WHERE id = ?').get(id) as { strikes: number; since: number | null; at: number | null; auto: number };
    const addShow = async () => (await owner.req('POST', '/api/monitored', { kind: 'show', tmdbId: 82728, search: false, profileId: hd() })).json();
    const search = async (id: number) => (await owner.req('POST', `/api/monitored/${id}/search`, { season: 1, episode: 2 })).json();

    it('takes the best of them after searches a day apart keep finding nothing better, and can undo it', async () => {
      await owner.req('PUT', '/api/settings/downloading', { acceptLowerQualityAfter: 3 });
      indexerReturns([{ title: 'Bluey.S01E02.480p.WEB-DL-GRP', size: GB / 4 }, { title: 'Bluey.S01E02.DVDRip.x264-OLD', size: GB / 4 }]);
      const m = await addShow();

      // The first search says why, and offers to take the best available now.
      expect((await search(m.id)).grabbed).toBe(0);
      const rejected = (await notices()).find((n) => n.type === 'rejected')!;
      expect(rejected.message).toMatch(/is not allowed by "HD-1080p"/);
      expect(rejected.actions).toEqual(['allow_lower', 'manual']);
      expect(col(m.id)).toMatchObject({ strikes: 1, at: null });

      // Three strikes inside a day: still waiting, in case HD copies of a new episode are on their way.
      expect((await search(m.id)).grabbed).toBe(0);
      expect((await search(m.id)).grabbed).toBe(0);
      expect(col(m.id)).toMatchObject({ strikes: 3, at: null });
      expect(grabbed()).toEqual([]);

      // A day after the first: the best one below the profile is grabbed, and it says so.
      t.app.ctx.dbHandle.sqlite.prepare('UPDATE monitored SET low_quality_since = ? WHERE id = ?').run(Date.now() - 25 * 3600_000, m.id);
      const fourth = await search(m.id);
      expect(fourth.grabbed).toBe(1);
      expect(fourth.message).toMatch(/takes the best of those/);
      expect(grabbed()).toEqual(['Bluey.S01E02.480p.WEB-DL-GRP']);
      expect(col(m.id)).toMatchObject({ strikes: 0, since: null, at: expect.any(Number) });
      const lowered = (await notices()).find((n) => n.type === 'quality_lowered')!;
      expect(lowered).toMatchObject({ monitoredId: m.id, actions: ['undo_lower'] });
      expect((await notices()).find((n) => n.type === 'rejected')).toBeUndefined();

      expect((await kid.req('POST', `/api/notices/undo-lower-quality/${m.id}`)).statusCode).toBe(403);
      expect((await owner.req('POST', `/api/notices/undo-lower-quality/${m.id}`)).json()).toEqual({ ok: true });
      expect(col(m.id)).toMatchObject({ at: null, auto: 0 });
      expect((await owner.req('POST', `/api/notices/undo-lower-quality/${m.id}`)).statusCode).toBe(400);
    });

    it('a release the profile allows ends the run of strikes', async () => {
      await owner.req('PUT', '/api/settings/downloading', { acceptLowerQualityAfter: 3 });
      indexerReturns([{ title: 'Bluey.S01E02.480p.WEB-DL-GRP', size: GB / 4 }]);
      const m = await addShow();
      await search(m.id);
      expect(col(m.id).strikes).toBe(1);
      indexerReturns([{ title: 'Bluey.S01E02.1080p.WEB-DL-GRP', size: GB / 2 }]);
      expect((await search(m.id)).grabbed).toBe(1);
      expect(col(m.id)).toMatchObject({ strikes: 0, since: null, at: null });
    });

    it('can be switched on straight away from the notice, or turned off for a title', async () => {
      indexerReturns([{ title: 'Bluey.S01E02.480p.WEB-DL-GRP', size: GB / 4 }]);
      const m = await addShow();
      await search(m.id);
      expect((await kid.req('PATCH', `/api/monitored/${m.id}`, { lowerQuality: true })).statusCode).toBe(403);
      expect((await owner.req('PATCH', `/api/monitored/${m.id}`, { lowerQuality: true })).statusCode).toBe(200);
      expect((await search(m.id)).grabbed).toBe(1);

      // Never: no strikes are counted, and anything taken before stops.
      const other = (await owner.req('POST', '/api/monitored', { kind: 'movie', tmdbId: 116149, search: false, profileId: hd() })).json();
      await owner.req('PATCH', `/api/monitored/${other.id}`, { autoQuality: false });
      indexerReturns([{ title: 'Paddington.2014.480p.WEB-DL-GRP', size: GB / 2 }]);
      await owner.req('POST', `/api/monitored/${other.id}/search`, {});
      expect(col(other.id)).toMatchObject({ strikes: 0, at: null, auto: 0 });
    });
  });

  it('never raises past the cap', async () => {
    await owner.req('PUT', '/api/settings/downloading', { maxEpisodeSizeGb: 1, oversize: 'skip', autoRaiseSizeAfter: 1, autoRaiseMaxEpisodeGb: 2 });
    const m = (await owner.req('POST', '/api/monitored', { kind: 'show', tmdbId: 82728, search: false })).json();
    indexerReturns([{ title: 'Bluey.S01E02.2160p.WEB-DL-GRP', size: 6 * GB }]);
    expect((await owner.req('POST', `/api/monitored/${m.id}/search`, { season: 1, episode: 2 })).json().grabbed).toBe(0);
    expect(t.app.ctx.dbHandle.sqlite.prepare('SELECT max_size_mb FROM monitored WHERE id = ?').get(m.id)).toEqual({ max_size_mb: null });
    expect((await notices()).find((n) => n.type === 'oversize')).toBeTruthy();
  });

  it('names the main reason releases were rejected, and dismisses until it changes', async () => {
    const m = (await owner.req('POST', '/api/monitored', { kind: 'show', tmdbId: 82728, search: false })).json();
    indexerReturns([{ title: 'Bluey.S01E02.1080p.WEB-DL-GRP', seeders: 0 }]);
    await owner.req('POST', `/api/monitored/${m.id}/search`, { season: 1, episode: 2 });
    const n = (await notices()).find((x) => x.type === 'rejected')!;
    expect(n.message).toMatch(/none fit: No seeders/);

    expect((await owner.req('POST', '/api/notices/dismiss', { key: n.key })).statusCode).toBe(200);
    expect((await notices()).find((x) => x.key === n.key)!.dismissed).toBe(true);
    expect((await owner.req('POST', '/api/notices/dismiss', { key: 'nothing:here' })).statusCode).toBe(404);

    // Episode 3 fails the same way: the notice is about something new, so it shows again.
    await owner.req('POST', `/api/monitored/${m.id}/search`, { season: 1, episode: 3 });
    indexerReturns([{ title: 'Bluey.S01E03.1080p.WEB-DL-GRP', seeders: 0 }]);
    await owner.req('POST', `/api/monitored/${m.id}/search`, { season: 1, episode: 3 });
    const again = (await notices()).find((x) => x.key === n.key)!;
    expect(again.scope).toBe('S01E02, S01E03');
    expect(again.dismissed).toBe(false);
  });

  it('lists seasons with gaps and big downloads waiting for a yes', async () => {
    const m = (await owner.req('POST', '/api/monitored', { kind: 'show', tmdbId: 82728, search: false })).json();
    t.app.ctx.dbHandle.sqlite.prepare("UPDATE monitored_episodes SET file_path = '/x.mkv', file_quality = 'WEBDL-1080p' WHERE monitored_id = ? AND episode = 1").run(m.id);
    const gap = (await notices()).find((n) => n.type === 'partial_season')!;
    expect(gap).toMatchObject({ title: 'Bluey', scope: 'Season 1', actions: ['search'] });
    expect(gap.message).toBe('1 of 3 aired episodes are in. Still missing: S01E02, S01E03.');

    await owner.req('PUT', '/api/settings/downloading', { maxEpisodeSizeGb: 1, oversize: 'ask', autoRaiseSizeAfter: 0 });
    indexerReturns([{ title: 'Bluey.S01E02.1080p.WEB-DL-GRP', size: 3 * GB }]);
    await owner.req('POST', `/api/monitored/${m.id}/search`, { season: 1, episode: 2 });
    const held = (await notices()).find((n) => n.type === 'held')!;
    expect(held).toMatchObject({ severity: 'action', scope: 'S01E02', actions: ['confirm', 'remove'] });
    // The gap notice no longer asks for an episode that's waiting on Downloads.
    expect((await notices()).find((n) => n.type === 'partial_season')!.message).toMatch(/Still missing: S01E03\.$/);
  });
  it('lists failed downloads until something newer is on its way, and collections missing a movie', async () => {
    const m = (await owner.req('POST', '/api/monitored', { kind: 'movie', tmdbId: 116149, search: false })).json();
    const db = t.app.ctx.dbHandle.sqlite;
    db.prepare("INSERT INTO downloads (monitored_id, title, protocol, status, error, added_at) VALUES (?, 'Paddington.2014.1080p-STUCK', 'torrent', 'failed', 'Stalled: no progress for 2 hours', ?)").run(m.id, Date.now() - 1000);
    const failed = (await notices()).find((n) => n.type === 'stalled')!;
    expect(failed).toMatchObject({ title: 'Paddington', actions: ['search', 'remove'] });
    db.prepare("INSERT INTO downloads (monitored_id, title, protocol, status, added_at) VALUES (?, 'Paddington.2014.1080p-NEW', 'torrent', 'queued', ?)").run(m.id, Date.now());
    expect((await notices()).find((n) => n.type === 'stalled')).toBeUndefined();

    // A collection with one movie on the server and one that isn't.
    db.prepare("INSERT INTO collections (id, name, source, created_at) VALUES (5, 'Bears', 'manual', 0)").run();
    db.prepare("INSERT INTO collection_items VALUES (5, 'movie', 116149, 'Paddington', 2014, NULL, 0)").run();
    db.prepare("INSERT INTO collection_items VALUES (5, 'movie', 346648, 'Paddington 2', 2017, NULL, 1)").run();
    db.prepare("INSERT INTO media (kind, tmdb_id, title, release_date) VALUES ('movie', 346648, 'Paddington 2', '2017-11-10')").run();
    db.prepare("INSERT INTO library_items (server, external_key, kind, title, tmdb_id) VALUES ('plex', '10', 'movie', 'Paddington', 116149)").run();
    const gap = (await notices()).find((n) => n.type === 'collection_gap')!;
    expect(gap).toMatchObject({ key: 'collection_gap:5', title: 'Bears', scope: '1 of 2 movies', collectionId: 5, actions: ['get_missing'] });
    expect(gap.message).toMatch(/^Missing Paddington 2 \(2017\)\./);
  });
});
