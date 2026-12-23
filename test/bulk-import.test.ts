import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { episodeByTitle } from "../src/server/arr/importer.js";
import { forgetSweepFailures, sweepDownloads } from "../src/server/arr/sweep.js";
import { Client, createUser, makeApp, setupOwner } from "./helpers.js";
import { fakeFetch, tmdbRoutes } from "./fakes.js";

const BLUEY_S1 = "https://api.themoviedb.org/3/tv/82728/season/1";
const titles = ["Magic Xylophone", "Hospital", "Keepy Uppy"];

describe("episode by title", () => {
  const eps = titles.map((title, i) => ({ id: i + 1, season: 1, episode: i + 1, title }));
  it("keeps the number when the title agrees, or when the name has no title it knows", () => {
    expect(episodeByTitle("Bluey.S01E02.Hospital.1080p.mkv", eps[1], eps)).toBeNull();
    expect(episodeByTitle("Bluey.S01E02.1080p.WEB-DL.mkv", eps[1], eps)).toBeNull();
    expect(episodeByTitle("Bluey.S01E02.Something.Else.mkv", eps[1], eps)).toBeNull();
  });
  it("follows the title when the number points at another episode", () => {
    expect(episodeByTitle("Bluey.S01E05.Hospital.1080p.mkv", undefined, eps)?.episode).toBe(2);
    expect(episodeByTitle("Bluey.S01E01.Keepy.Uppy.REPACK.mkv", eps[0], eps)?.episode).toBe(3);
    // TMDB sometimes joins a cartoon's two segments into one episode.
    const joined = [{ id: 9, season: 3, episode: 17, title: "Krabby Land / The Camping Episode" }];
    expect(episodeByTitle("SpongeBob.S03E34.The.Camping.Episode.1080p.mkv", undefined, joined)?.episode).toBe(17);
    // Generic titles say nothing.
    expect(episodeByTitle("Show.S01E05.Episode.2.mkv", undefined, [{ id: 1, season: 1, episode: 2, title: "Episode 2" }])).toBeNull();
  });
});

describe("import whole show", () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  let owner: Client;
  let media: string;
  let dl: string;
  const old = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
  const release = "Kids TV/Bluey.S01.1080p.WEB-DL.AAC2.0-GRP";
  const put = (name: string) => {
    const f = path.join(dl, release, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, name);
    fs.utimesSync(f, old, old);
    return f;
  };
  const season1 = () => {
    const dir = path.join(media, "tv", "Bluey (2018)", "Season 1");
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  };

  beforeEach(async () => {
    forgetSweepFailures();
    t = await makeApp();
    owner = await setupOwner(t.app);
    media = path.join(t.dir, "media");
    dl = path.join(t.dir, "downloads");
    fs.mkdirSync(dl, { recursive: true });
    fakeFetch({
      ...tmdbRoutes,
      [BLUEY_S1]: () => ({
        season_number: 1,
        episodes: titles.map((name, i) => ({ episode_number: i + 1, name, air_date: "2018-10-01", overview: "", still_path: null, runtime: 7, episode_type: "standard" })),
      }),
    });
    await owner.req("PUT", "/api/settings/metadata", { tmdbApiKey: "k" });
    await owner.req("PUT", "/api/settings/media", {
      downloadsPath: dl,
      moviesPath: path.join(media, "movies"),
      tvPath: path.join(media, "tv"),
      importMode: "move",
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  const finish = async (id: number) => {
    for (let i = 0; i < 100; i++) {
      const s = (await owner.req("GET", `/api/manual-import/bulk/${id}`)).json() as { running: boolean; imported: number; skipped: string[]; total: number; done: number };
      if (!s.running) return s;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("still running");
  };

  it("imports every file of a show it doesn't monitor yet, each as the episode its name says", async () => {
    put("Bluey.S01E01.Magic.Xylophone.1080p.WEB-DL-GRP.mkv");
    // Numbered differently from TMDB: the title says which episode it is.
    put("Bluey.S01E05.Hospital.1080p.WEB-DL-GRP.mkv");
    put("Bluey.S01E03.Keepy.Uppy.1080p.WEB-DL-GRP.mkv");
    // Its title is an episode another file already filled: left, not swapped in over it.
    put("Bluey.S01E07.Keepy.Uppy.Extended.1080p.WEB-DL-GRP.mkv");
    // Not an episode TMDB has.
    put("Bluey.S01E09.Unknown.1080p.WEB-DL-GRP.mkv");

    // Not monitored, so the sweep leaves all of it; the list says so.
    expect(await sweepDownloads(t.app.ctx, { now: true })).toMatchObject({ imported: 0 });
    const list = (await owner.req("GET", "/api/manual-import")).json() as { files: { path: string; monitoredId: number | null; guess: { title: string } }[] };
    expect(list.files).toHaveLength(5);
    expect(list.files.every((f) => f.monitoredId === null && f.guess.title === "Bluey")).toBe(true);

    const res = await owner.req("POST", "/api/manual-import/bulk", { paths: list.files.map((f) => f.path), tmdbId: 82728 });
    expect(res.statusCode).toBe(202);
    const s = await finish((res.json() as { id: number }).id);
    expect(s).toMatchObject({ total: 5, done: 5, imported: 3 });
    expect(s.skipped).toHaveLength(2);
    expect(s.skipped.join("\n")).toMatch(/E07.*another file in this import/);
    expect(s.skipped.join("\n")).toMatch(/E09.*not a known episode/);

    const files = season1();
    expect(files).toHaveLength(3);
    expect(files.some((f) => /S01E02/.test(f) && /Hospital/.test(f))).toBe(true);
    // The show is monitored now, and the files it couldn't place are still waiting.
    const after = (await owner.req("GET", "/api/manual-import")).json() as { files: { name: string; monitoredId: number | null }[] };
    expect(after.files.map((f) => path.basename(f.name)).sort()).toEqual([
      "Bluey.S01E07.Keepy.Uppy.Extended.1080p.WEB-DL-GRP.mkv",
      "Bluey.S01E09.Unknown.1080p.WEB-DL-GRP.mkv",
    ]);
    expect(after.files.every((f) => f.monitoredId !== null)).toBe(true);
  });

  it("only takes files in the downloads or watch folders, and only managers can ask", async () => {
    const outside = path.join(t.dir, "elsewhere.S01E01.mkv");
    fs.writeFileSync(outside, "x");
    expect((await owner.req("POST", "/api/manual-import/bulk", { paths: [outside], tmdbId: 82728 })).statusCode).toBe(400);
    expect((await owner.req("POST", "/api/manual-import/bulk", { paths: [], tmdbId: 82728 })).statusCode).toBe(400);

    const file = put("Bluey.S01E01.Magic.Xylophone.1080p.WEB-DL-GRP.mkv");
    const u = await createUser(owner, "kid", "user");
    const kid = new Client(t.app);
    await kid.login("kid", u.password);
    expect((await kid.req("POST", "/api/manual-import/bulk", { paths: [file], tmdbId: 82728 })).statusCode).toBe(403);
    expect((await kid.req("GET", "/api/manual-import/bulk/1")).statusCode).toBe(403);
    expect(fs.existsSync(file)).toBe(true);

    const m = await createUser(owner, "mgr", "manager");
    const mgr = new Client(t.app);
    await mgr.login("mgr", m.password);
    const res = await mgr.req("POST", "/api/manual-import/bulk", { paths: [file], tmdbId: 82728 });
    expect(res.statusCode).toBe(202);
    expect(await finish((res.json() as { id: number }).id)).toMatchObject({ imported: 1 });
  });
});
