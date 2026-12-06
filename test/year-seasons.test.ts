import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetSweepFailures, sweepDownloads } from '../src/server/arr/sweep.js';
import { parseRelease } from '../src/server/arr/parser.js';
import { buildYearSeasons } from '../src/server/arr/seasons.js';
import { decide } from '../src/server/arr/decision.js';
import { seasonOfFolder } from '../src/server/files/service.js';
import { Client, createUser, makeApp, setupOwner } from './helpers.js';
import { fakeFetch, tmdbRoutes } from './fakes.js';

// TMDB numbers Looney Tunes 1, 2, 3…; the library (TheTVDB, Plex) files it by year.
const LT = 1959;
const TMDB = 'https://api.themoviedb.org/3';
const ep = (n: number, name: string, air: string) => ({ episode_number: n, name, air_date: air, overview: '', still_path: null, runtime: 7, episode_type: 'standard' });
const looneyRoutes = {
  [`${TMDB}/tv/${LT}/season/1`]: () => ({ season_number: 1, episodes: [ep(1, 'Sinkin in the Bathtub', '1930-04-19'), ep(2, 'Congo Jazz', '1930-09-01'), ep(3, 'Hold Anything', '1930-10-01')] }),
  [`${TMDB}/tv/${LT}/season/2`]: () => ({ season_number: 2, episodes: [ep(1, 'Box Car Blues', '1931-01-01'), ep(2, 'Big Man from the North', '1931-02-01')] }),
  [`${TMDB}/tv/${LT}`]: () => ({
    id: LT,
    name: 'Looney Tunes',
    overview: '',
    first_air_date: '1930-04-19',
    status: 'Ended',
    poster_path: null,
    backdrop_path: null,
    vote_average: 8,
    genres: [{ id: 16, name: 'Animation' }],
    networks: [],
    episode_run_time: [7],
    next_episode_to_air: null,
    seasons: [
      { season_number: 1, name: 'Season 1', episode_count: 3, air_date: '1930-04-19', poster_path: null },
      { season_number: 2, name: 'Season 2', episode_count: 2, air_date: '1931-01-01', poster_path: null },
    ],
    external_ids: { imdb_id: null, tvdb_id: 72514 },
    videos: { results: [] },
  }),
};

describe('year numbering', () => {
  it('parses releases and folders named by year', () => {
    expect(parseRelease('Looney.Tunes.S1936E05.1080p.WEB-DL-GRP')).toMatchObject({ title: 'Looney Tunes', season: 1936, episodes: [5] });
    expect(parseRelease('Looney Tunes Season 1936 1080p WEB-DL')).toMatchObject({ season: 1936, fullSeason: true });
    expect(parseRelease('Bluey.S01E02.1080p.WEB-DL-GRP')).toMatchObject({ season: 1, episodes: [2] });
    expect(seasonOfFolder('Season 1936')).toBe(1936);
    expect(seasonOfFolder('Season 07')).toBe(7);
  });

  it('maps TMDB episodes to their year, by title where the server knows it and by air date otherwise', () => {
    const map = buildYearSeasons(
      [
        { season: 1, episode: 1, title: 'A', airDate: '1930-04-19' },
        { season: 1, episode: 2, title: 'B', airDate: '1930-09-01' },
        { season: 1, episode: 3, title: 'C', airDate: '1931-01-01' },
        { season: 2, episode: 1, title: 'D', airDate: '1931-03-01' },
        { season: 0, episode: 1, title: 'Special', airDate: '1940-01-01' },
      ],
      [{ season: 1931, episode: 7, title: 'D' }],
    )!;
    expect(map.toDisk(1, 1)).toEqual({ season: 1930, episode: 1 });
    expect(map.toDisk(1, 3)).toEqual({ season: 1931, episode: 1 });
    expect(map.toDisk(2, 1)).toEqual({ season: 1931, episode: 7 });
    expect(map.fromDisk(1930, 2)).toEqual({ season: 1, episode: 2 });
    expect(map.toDisk(0, 1)).toEqual({ season: 0, episode: 1 });
    // TMDB already by year: nothing to translate.
    expect(buildYearSeasons([{ season: 1936, episode: 1, title: 'x', airDate: '1936-01-01' }])).toBeNull();
  });
});

describe('searching a show filed by year', () => {
  const profile = { id: 1, name: 'Any', qualities: ['WEBDL-1080p'] as never, cutoff: 'WEBDL-1080p' as never, upgradesAllowed: true, language: 'any' } as never;
  const rel = (title: string) => ({ title, size: 300 * 1024 ** 2, indexer: 'x', protocol: 'torrent' as const, downloadUrl: 'magnet:?', guid: title });
  const target = {
    kind: 'show' as const,
    title: 'Looney Tunes',
    year: 1930,
    episodes: [
      { season: 1, episode: 2, currentQuality: null, disk: { season: 1930, episode: 2 } },
      { season: 2, episode: 1, currentQuality: null, disk: { season: 1931, episode: 1 } },
    ],
  };
  it('takes a release named by year as the TMDB episode it is', () => {
    expect(decide(rel('Looney.Tunes.S1930E02.1080p.WEB-DL-GRP') as never, target, profile, new Set())).toMatchObject({ accepted: true, covers: { season: 1, episodes: [2] } });
    expect(decide(rel('Looney.Tunes.Season.1931.1080p.WEB-DL-GRP') as never, target, profile, new Set())).toMatchObject({ accepted: true, covers: { season: 2, episodes: [1] } });
    expect(decide(rel('Looney.Tunes.S1930E05.1080p.WEB-DL-GRP') as never, target, profile, new Set()).rejections).toContain('No wanted episodes in this release');
  });
});

describe('shows filed by year', () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  let owner: Client;
  let media: string;
  let dl: string;
  let show: string;
  let id: number;
  const old = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  const put = (file: string, body = 'video') => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    fs.utimesSync(file, old, old);
    return file;
  };
  const sql = () => t.app.ctx.dbHandle.sqlite;
  const fileOf = (season: number, episode: number) =>
    (sql().prepare('SELECT file_path FROM monitored_episodes WHERE monitored_id = ? AND season = ? AND episode = ?').get(id, season, episode) as { file_path: string | null }).file_path;

  beforeEach(async () => {
    forgetSweepFailures();
    t = await makeApp();
    owner = await setupOwner(t.app);
    media = path.join(t.dir, 'media');
    dl = path.join(t.dir, 'downloads');
    show = path.join(media, 'tv', 'Looney Tunes');
    fs.mkdirSync(dl, { recursive: true });
    // The library already files it by year.
    put(path.join(show, 'Season 1930', 'Looney Tunes - S1930E01 - Sinkin in the Bathtub.mkv'));
    fakeFetch({ ...tmdbRoutes, ...looneyRoutes });
    await owner.req('PUT', '/api/settings/metadata', { tmdbApiKey: 'k' });
    await owner.req('PUT', '/api/settings/media', { downloadsPath: dl, moviesPath: path.join(media, 'movies'), tvPath: path.join(media, 'tv'), importMode: 'move' });
    const profiles = (await owner.req('GET', '/api/profiles')).json() as { id: number }[];
    const res = await owner.req('POST', '/api/monitored', { kind: 'show', tmdbId: LT, profileId: profiles[0]!.id, search: false });
    expect(res.statusCode).toBe(200);
    id = (sql().prepare('SELECT id FROM monitored WHERE tmdb_id = ?').get(LT) as { id: number }).id;
    sql().prepare('UPDATE monitored SET path = ? WHERE id = ?').run(show, id);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  it('links files in year folders to the TMDB episodes they are', async () => {
    expect((await owner.req('POST', `/api/monitored/${id}/scan`, {})).json()).toMatchObject({ found: 1 });
    expect(fileOf(1, 1)).toBe(path.join(show, 'Season 1930', 'Looney Tunes - S1930E01 - Sinkin in the Bathtub.mkv'));
  });

  it('imports into year folders, from releases numbered either way', async () => {
    put(path.join(dl, 'Looney.Tunes.S01E02.1080p.WEB-DL-GRP', 'Looney.Tunes.S01E02.1080p.WEB-DL-GRP.mkv'));
    put(path.join(dl, 'Looney.Tunes.S1931E02.1080p.WEB-DL-GRP.mkv'));
    const r = await sweepDownloads(t.app.ctx);
    expect(r.imported).toBe(2);
    expect(fs.readdirSync(show).sort()).toEqual(['Season 1930', 'Season 1931']);
    expect(fileOf(1, 2)).toMatch(/Season 1930[\\/]Looney Tunes - S1930E02 - Congo Jazz\.mkv$/);
    expect(fileOf(2, 2)).toMatch(/Season 1931[\\/]Looney Tunes - S1931E02 - Big Man from the North\.mkv$/);
  });

  it('moves episodes filed in numbered folders into their year folders and removes the empty ones', async () => {
    // What the backlog import did: "Season 01" and "Season 02" beside the year folders.
    const wrong1 = put(path.join(show, 'Season 01', 'Looney Tunes - S01E02 - Congo Jazz.mkv'));
    put(path.join(show, 'Season 01', 'Looney Tunes - S01E02 - Congo Jazz.en.srt'), 'subs');
    const wrong2 = put(path.join(show, 'Season 02', 'Looney Tunes - S02E01 - Box Car Blues.mkv'));
    // A second copy of an episode the library already had (smaller than the one there).
    const dupe = put(path.join(show, 'Season 01', 'Looney Tunes - S01E01 - Sinkin in the Bathtub.mkv'), 'v');
    sql().prepare('UPDATE monitored_episodes SET file_path = ? WHERE monitored_id = ? AND season = ? AND episode = ?').run(wrong1, id, 1, 2);
    sql().prepare('UPDATE monitored_episodes SET file_path = ? WHERE monitored_id = ? AND season = ? AND episode = ?').run(wrong2, id, 2, 1);
    sql().prepare('UPDATE monitored_episodes SET file_path = ? WHERE monitored_id = ? AND season = ? AND episode = ?').run(dupe, id, 1, 1);

    // Managers only.
    const u = await createUser(owner, 'kid', 'user');
    const user = new Client(t.app);
    await user.login('kid', u.password);
    expect((await user.req('GET', `/api/monitored/${id}/season-folders`)).statusCode).toBe(403);
    expect((await user.req('POST', `/api/monitored/${id}/season-folders`, {})).statusCode).toBe(403);

    const preview = (await owner.req('GET', `/api/monitored/${id}/season-folders`)).json() as { from: string; to: string }[];
    expect(preview.map((p) => path.relative(show, p.to)).sort()).toEqual([
      path.join('Season 1930', 'Looney Tunes - S1930E01 - Sinkin in the Bathtub.mkv'),
      path.join('Season 1930', 'Looney Tunes - S1930E02 - Congo Jazz.mkv'),
      path.join('Season 1931', 'Looney Tunes - S1931E01 - Box Car Blues.mkv'),
    ]);
    const res = (await owner.req('POST', `/api/monitored/${id}/season-folders`, {})).json();
    expect(res).toMatchObject({ moved: 2, duplicates: 1, errors: [] });
    expect(fs.readdirSync(show).filter((d) => !d.startsWith('.')).sort()).toEqual(['Season 1930', 'Season 1931']);
    expect(fs.readdirSync(path.join(show, 'Season 1930')).sort()).toEqual([
      'Looney Tunes - S1930E01 - Sinkin in the Bathtub.mkv',
      'Looney Tunes - S1930E02 - Congo Jazz.en.srt',
      'Looney Tunes - S1930E02 - Congo Jazz.mkv',
    ]);
    // The larger copy already in the year folder stayed.
    expect(fs.readFileSync(path.join(show, 'Season 1930', 'Looney Tunes - S1930E01 - Sinkin in the Bathtub.mkv'), 'utf8')).toBe('video');
    expect(fileOf(1, 1)).toBe(path.join(show, 'Season 1930', 'Looney Tunes - S1930E01 - Sinkin in the Bathtub.mkv'));
    expect(fileOf(2, 1)).toBe(path.join(show, 'Season 1931', 'Looney Tunes - S1931E01 - Box Car Blues.mkv'));
    expect((await owner.req('GET', `/api/monitored/${id}/season-folders`)).json()).toEqual([]);
  });
});
