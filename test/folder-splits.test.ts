import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isTitleFolder, seasonDir } from "../src/server/files/service.js";
import { Client, createUser, makeApp, setupOwner } from "./helpers.js";
import { fakeFetch, tmdbRoutes } from "./fakes.js";

const put = (f: string, body = "video") => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, body);
  return f;
};

describe("which folders are a title’s own", () => {
  const cia = { title: "CIA", year: 2026, tmdbId: 500 };
  it("takes the title with a year one off and its own id tags, and nothing else", () => {
    expect(isTitleFolder(cia, "CIA (2026)")).toBe(true);
    expect(isTitleFolder(cia, "CIA (2025)")).toBe(true);
    expect(isTitleFolder(cia, "CIA")).toBe(true);
    expect(isTitleFolder(cia, "CIA (2025) {tmdb-500}")).toBe(true);
    expect(isTitleFolder(cia, "CIA (2025) [tvdbid-123]")).toBe(true);
    expect(isTitleFolder(cia, "CIA (2023)")).toBe(false);
    expect(isTitleFolder(cia, "CIA (2025) {tmdb-501}")).toBe(false);
    expect(isTitleFolder(cia, "CIA Declassified (2025)")).toBe(false);
    expect(isTitleFolder(cia, "CIA.2025.1080p")).toBe(false);
  });

  it("files a season into the folder already there for it, padded or not", () => {
    const show = fs.mkdtempSync(path.join(fs.mkdtempSync("/tmp/cm-"), "show-"));
    fs.mkdirSync(path.join(show, "Season 1"));
    expect(seasonDir(show, "Season 01", 1)).toBe(path.join(show, "Season 1"));
    expect(seasonDir(show, "Season 02", 2)).toBe(path.join(show, "Season 02"));
    fs.mkdirSync(path.join(show, "Specials"));
    expect(seasonDir(show, "Season 00", 0)).toBe(path.join(show, "Specials"));
  });
});

describe("shows split across folders", () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  let owner: Client;
  let kid: Client;
  let tv: string;
  let dl: string;

  beforeEach(async () => {
    t = await makeApp();
    owner = await setupOwner(t.app);
    tv = path.join(t.dir, "media", "tv");
    dl = path.join(t.dir, "downloads");
    fs.mkdirSync(dl, { recursive: true });
    fs.mkdirSync(tv, { recursive: true });
    fakeFetch(tmdbRoutes);
    await owner.req("PUT", "/api/settings/metadata", { tmdbApiKey: "k" });
    await owner.req("PUT", "/api/settings/media", {
      downloadsPath: dl,
      moviesPath: path.join(t.dir, "media", "movies"),
      tvPath: tv,
    });
    const u = await createUser(owner, "kid", "user");
    kid = new Client(t.app);
    await kid.login("kid", u.password);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  it("new episodes join the folder already there when its year is one off, in its unpadded season folder", async () => {
    // The library had "Bluey (2017)" (premiere year) with "Season 1"; TMDB dates the show 2018.
    const old = path.join(tv, "Bluey (2017)");
    fs.mkdirSync(path.join(old, "Season 1"), { recursive: true });
    const m = (
      await owner.req("POST", "/api/monitored", {
        kind: "show",
        tmdbId: 82728,
        search: false,
      })
    ).json();
    expect(m.path ?? null).toBeNull();
    await owner.req("PUT", "/api/settings/naming", {
      seasonFolder: "Season {season:00}",
    });
    const ep = put(path.join(dl, "Bluey.S01E02.720p.WEB-DL.mkv"));
    const r = (
      await owner.req("POST", "/api/manual-import", {
        path: ep,
        kind: "show",
        tmdbId: 82728,
        season: 1,
        episodes: [2],
        mode: "move",
      })
    ).json();
    expect(r.imported[0]).toContain(
      path.join("Bluey (2017)", "Season 1") + path.sep,
    );
    expect(fs.existsSync(path.join(tv, "Bluey (2018)"))).toBe(false);
  });

  it('new season folders are "Season 1" by default', async () => {
    await owner.req("POST", "/api/monitored", {
      kind: "show",
      tmdbId: 82728,
      search: false,
    });
    const ep = put(path.join(dl, "Bluey.S01E01.720p.WEB-DL.mkv"));
    await owner.req("POST", "/api/manual-import", {
      path: ep,
      kind: "show",
      tmdbId: 82728,
      season: 1,
      episodes: [1],
      mode: "move",
    });
    expect(fs.readdirSync(path.join(tv, "Bluey (2018)"))).toEqual(["Season 1"]);
  });

  it("reports split shows and seasons, and merges them without deleting anything", async () => {
    const m = (
      await owner.req("POST", "/api/monitored", {
        kind: "show",
        tmdbId: 82728,
        search: false,
      })
    ).json();
    const keep = path.join(tv, "Bluey (2018)");
    const other = path.join(tv, "Bluey (2017)");
    put(path.join(keep, "Season 1", "Bluey - S01E01.mkv"));
    put(path.join(keep, "Season 01", "Bluey - S01E02.mkv"));
    put(path.join(other, "Season 01", "Bluey - S01E03.mkv"));
    put(path.join(other, "Season 01", "Bluey - S01E03.en.srt"), "subs");
    // The same name in both: left where it is.
    put(path.join(other, "Season 1", "Bluey - S01E01.mkv"), "other copy");
    // A different show of a similar name is never touched.
    put(path.join(tv, "Bluey Minisodes (2017)", "Season 1", "x.mkv"));

    expect((await kid.req("GET", "/api/duplicates/folders")).statusCode).toBe(
      403,
    );
    expect(
      (
        await kid.req("POST", "/api/duplicates/folders/merge", {
          monitoredId: m.id,
        })
      ).statusCode,
    ).toBe(403);
    const report = (await owner.req("GET", "/api/duplicates/folders")).json();
    expect(report).toHaveLength(1);
    expect(report[0]).toMatchObject({ monitoredId: m.id, keep });
    expect(report[0].folders).toEqual([{ path: other, videos: 2 }]);
    expect(report[0].seasons.map((s: { season: number }) => s.season)).toEqual([
      1, 1,
    ]);
    // Reading the report changes nothing on disk.
    expect(fs.existsSync(path.join(keep, "Season 01"))).toBe(true);

    const r = (
      await owner.req("POST", "/api/duplicates/folders/merge", {
        monitoredId: m.id,
      })
    ).json();
    expect(r.folder).toBe(keep);
    expect(r.moved).toBe(3);
    expect(r.conflicts).toEqual([
      path.join(other, "Season 1", "Bluey - S01E01.mkv"),
    ]);
    expect(fs.readdirSync(keep)).toEqual(["Season 1"]);
    expect(fs.readdirSync(path.join(keep, "Season 1")).sort()).toEqual([
      "Bluey - S01E01.mkv",
      "Bluey - S01E02.mkv",
      "Bluey - S01E03.en.srt",
      "Bluey - S01E03.mkv",
    ]);
    expect(
      fs.readFileSync(
        path.join(keep, "Season 1", "Bluey - S01E01.mkv"),
        "utf8",
      ),
    ).toBe("video");
    expect(
      fs.readFileSync(
        path.join(other, "Season 1", "Bluey - S01E01.mkv"),
        "utf8",
      ),
    ).toBe("other copy");
    expect(fs.existsSync(path.join(other, "Season 01"))).toBe(false);
    expect(
      fs.existsSync(
        path.join(tv, "Bluey Minisodes (2017)", "Season 1", "x.mkv"),
      ),
    ).toBe(true);

    const files = (
      await owner.req("GET", `/api/monitored/${m.id}/files`)
    ).json();
    expect(files.folder).toBe(keep);
    expect(
      files.files.map((f: { path: string }) => path.basename(f.path)).sort(),
    ).toEqual([
      "Bluey - S01E01.mkv",
      "Bluey - S01E02.mkv",
      "Bluey - S01E03.mkv",
    ]);
    const audit = t.app.ctx.dbHandle.sqlite
      .prepare(
        "SELECT action FROM audit_log WHERE action = 'files.folders_merged'",
      )
      .all();
    expect(audit).toHaveLength(1);
  });
});
