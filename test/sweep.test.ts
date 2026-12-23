import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetSweepFailures,
  SWEEP_WAIT,
  sweepDownloads,
} from "../src/server/arr/sweep.js";
import { Client, createUser, makeApp, setupOwner } from "./helpers.js";
import { fakeFetch, tmdbRoutes } from "./fakes.js";

describe("downloads folder sweep", () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  let owner: Client;
  let media: string;
  let dl: string;
  const old = (Date.now() - 2 * 60 * 60 * 1000) / 1000;

  /** Writes a file in the downloads folder that last changed two hours ago. */
  const put = (rel: string, body = "video") => {
    const f = path.join(dl, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
    fs.utimesSync(f, old, old);
    fs.utimesSync(path.dirname(f), old, old);
    return f;
  };
  const sql = () => t.app.ctx.dbHandle.sqlite;
  const tvFiles = () => {
    const season = path.join(media, "tv", "Bluey (2018)", "Season 1");
    return fs.existsSync(season) ? fs.readdirSync(season).sort() : [];
  };

  beforeEach(async () => {
    forgetSweepFailures();
    t = await makeApp();
    owner = await setupOwner(t.app);
    media = path.join(t.dir, "media");
    dl = path.join(t.dir, "downloads");
    fs.mkdirSync(dl, { recursive: true });
    fakeFetch({ ...tmdbRoutes });
    await owner.req("PUT", "/api/settings/metadata", { tmdbApiKey: "k" });
    await owner.req("PUT", "/api/settings/media", {
      downloadsPath: dl,
      moviesPath: path.join(media, "movies"),
      tvPath: path.join(media, "tv"),
      importMode: "move",
    });
    const profiles = (await owner.req("GET", "/api/profiles")).json() as {
      id: number;
      kind?: string;
    }[];
    expect(
      (
        await owner.req("POST", "/api/monitored", {
          kind: "show",
          tmdbId: 82728,
          profileId: profiles[0]!.id,
          search: false,
        })
      ).statusCode,
    ).toBe(200);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await t.close();
  });

  it("imports finished downloads in category folders that match a monitored show, and clears emptied folders", async () => {
    // Multi-episode release in a "tv" category folder, with leftovers beside it.
    put(
      "tv/Bluey.S01E01E02.1080p.WEB-DL.AAC2.0-GRP/Bluey.S01E01E02.1080p.WEB-DL.AAC2.0-GRP.mkv",
    );
    put("tv/Bluey.S01E01E02.1080p.WEB-DL.AAC2.0-GRP/Bluey.nfo", "info");
    // A loose file with a year in the show's name, in a "completed" folder.
    put("completed/Bluey.2018.S01E03.720p.WEB-DL-GRP.mkv");
    // An episode Cinemask doesn't know of waits for review instead of failing.
    put(
      "completed/Bluey.S01E09.1080p.WEB-DL-GRP/Bluey.S01E09.1080p.WEB-DL-GRP.mkv",
    );
    // Not monitored: left for Downloads → Import.
    put(
      "completed/Some.Other.Show.S01E01.1080p.WEB-DL-X/Some.Other.Show.S01E01.1080p.WEB-DL-X.mkv",
    );
    // A release folder whose video went long ago: only an .nfo and an empty Subs folder left.
    put("completed/Old.Show.S02E05.1080p.WEB-DL-X/release.nfo", "info");
    fs.mkdirSync(
      path.join(dl, "completed/Old.Show.S02E05.1080p.WEB-DL-X/Subs"),
    );
    fs.utimesSync(
      path.join(dl, "completed/Old.Show.S02E05.1080p.WEB-DL-X"),
      old,
      old,
    );
    // Something still being written.
    fs.mkdirSync(path.join(dl, "tv", "Bluey.S01E02.2160p.WEB-DL-NEW"));
    fs.writeFileSync(
      path.join(
        dl,
        "tv",
        "Bluey.S01E02.2160p.WEB-DL-NEW",
        "Bluey.S01E02.2160p.WEB-DL-NEW.mkv",
      ),
      "part",
    );

    const r = await sweepDownloads(t.app.ctx);
    expect(r).toMatchObject({ imported: 2, held: 1 });
    expect(tvFiles()).toHaveLength(2);
    expect(tvFiles().some((f) => /S01E01-E02|S01E01E02/.test(f))).toBe(true);
    // Moved; the release folder went with its leftovers, the old empty one too. Category folders stay.
    expect(fs.readdirSync(path.join(dl, "tv")).sort()).toEqual([
      "Bluey.S01E02.2160p.WEB-DL-NEW",
    ]);
    expect(fs.readdirSync(path.join(dl, "completed")).sort()).toEqual([
      "Some.Other.Show.S01E01.1080p.WEB-DL-X",
    ]);
    expect(
      fs.existsSync(
        path.join(
          dl,
          "Needs review",
          "Bluey (2018)",
          "Bluey.S01E09.1080p.WEB-DL-GRP.mkv",
        ),
      ),
    ).toBe(true);
    const rows = sql()
      .prepare("SELECT title, status, indexer FROM downloads ORDER BY id")
      .all() as { title: string; status: string; indexer: string }[];
    expect(rows.filter((x) => x.status === "imported")).toHaveLength(3);
    expect(rows.every((x) => x.indexer === "Downloads folder")).toBe(true);

    // Nothing new: a second sweep changes nothing.
    expect(await sweepDownloads(t.app.ctx)).toEqual({
      imported: 0,
      held: 0,
      cleaned: 0,
    });
    expect(sql().prepare("SELECT COUNT(*) AS n FROM downloads").get()).toEqual({
      n: rows.length,
    });
  });

  it("retries its own download that finished but failed to import, and leaves hardlinked copies alone", async () => {
    await owner.req("PUT", "/api/settings/media", { importMode: "hardlink" });
    const show = sql().prepare("SELECT id FROM monitored").get() as {
      id: number;
    };
    const title = "Bluey.S01E03.1080p.WEB-DL.AAC2.0-GRP";
    const now = Date.now();
    const { lastInsertRowid } = sql()
      .prepare(
        "INSERT INTO downloads (monitored_id, title, protocol, indexer, status, progress, added_at, completed_at, error, output_path) VALUES (?, ?, 'torrent', 'Test', 'failed', 1, ?, ?, ?, ?)",
      )
      .run(
        show.id,
        title,
        now - 86_400_000,
        now - 86_400_000,
        "No video files found at /data/tv/x",
        `/data/tv/${title}`,
      );
    // Failed before it finished (stalled): may be half a file, so it isn't touched.
    sql()
      .prepare(
        "INSERT INTO downloads (monitored_id, title, protocol, indexer, status, progress, added_at, error) VALUES (?, ?, 'torrent', 'Test', 'failed', 0.4, ?, 'Stalled')",
      )
      .run(show.id, "Bluey.S01E01.1080p.WEB-DL-STALL", now - 86_400_000);
    put(`tv/${title}/${title}.mkv`);

    expect(await sweepDownloads(t.app.ctx)).toMatchObject({ imported: 1 });
    expect(
      sql()
        .prepare("SELECT status, error FROM downloads WHERE id = ?")
        .get(lastInsertRowid),
    ).toEqual({ status: "imported", error: null });
    expect(sql().prepare("SELECT COUNT(*) AS n FROM downloads").get()).toEqual({
      n: 2,
    });
    // Hardlinked: the download keeps its copy, and it isn't imported again.
    expect(fs.existsSync(path.join(dl, "tv", title, `${title}.mkv`))).toBe(
      true,
    );
    forgetSweepFailures();
    expect(await sweepDownloads(t.app.ctx)).toEqual({
      imported: 0,
      held: 0,
      cleaned: 0,
    });
  });

  it("clears out what imported usenet downloads left behind, but not torrents or fresh ones", async () => {
    const show = sql().prepare("SELECT id FROM monitored").get() as { id: number };
    const now = Date.now();
    const add = (title: string, protocol: string) =>
      sql()
        .prepare(
          "INSERT INTO downloads (monitored_id, title, protocol, indexer, status, progress, added_at, completed_at, imported_at, output_path) VALUES (?, ?, ?, 'Test', 'imported', 1, ?, ?, ?, ?)",
        )
        .run(show.id, title, protocol, now - 86_400_000, now - 86_400_000, now - 86_400_000, `/data/Kids TV/${title}`);
    // Only the archives are left, and a season pack's episodes the library already had.
    add("Bluey.S01.1080p.WEB-DL-NZB", "usenet");
    put("Kids TV/Bluey.S01.1080p.WEB-DL-NZB/Bluey.S01.1080p.WEB-DL-NZB.7z", "packed");
    put("Kids TV/Bluey.S01.1080p.WEB-DL-NZB/Bluey.S01E05.1080p.WEB-DL-NZB.mkv");
    // A torrent keeps its files to seed.
    add("Bluey.S01.1080p.WEB-DL-TOR", "torrent");
    put("Kids TV/Bluey.S01.1080p.WEB-DL-TOR/Bluey.S01.1080p.WEB-DL-TOR.rar", "packed");
    // Imported a minute ago: left until it has settled.
    add("Bluey.S02.1080p.WEB-DL-NEW", "usenet");
    fs.mkdirSync(path.join(dl, "Kids TV", "Bluey.S02.1080p.WEB-DL-NEW"));
    fs.writeFileSync(path.join(dl, "Kids TV", "Bluey.S02.1080p.WEB-DL-NEW", "x.7z"), "packed");
    fs.utimesSync(path.join(dl, "Kids TV"), old, old);

    expect(await sweepDownloads(t.app.ctx)).toMatchObject({ cleaned: 1 });
    expect(fs.readdirSync(path.join(dl, "Kids TV")).sort()).toEqual([
      "Bluey.S01.1080p.WEB-DL-TOR",
      "Bluey.S02.1080p.WEB-DL-NEW",
    ]);

    // Turned off, nothing goes.
    await owner.req("PUT", "/api/settings/media", { cleanUpImported: false });
    put("Kids TV/Bluey.S02.1080p.WEB-DL-NEW/x.7z", "packed");
    expect(await sweepDownloads(t.app.ctx)).toMatchObject({ cleaned: 0 });
    expect(fs.existsSync(path.join(dl, "Kids TV", "Bluey.S02.1080p.WEB-DL-NEW"))).toBe(true);
  });

  it("does nothing when turned off, unless asked by hand; only managers can ask", async () => {
    put("completed/Bluey.S01E01.1080p.WEB-DL-GRP.mkv");
    await owner.req("PUT", "/api/settings/media", { sweepDownloads: false });
    expect(await sweepDownloads(t.app.ctx)).toEqual({
      imported: 0,
      held: 0,
      cleaned: 0,
    });

    const u = await createUser(owner, "kid", "user");
    const kid = new Client(t.app);
    await kid.login("kid", u.password);
    expect(
      (await kid.req("POST", "/api/manual-import/sweep", {})).statusCode,
    ).toBe(403);

    const res = await owner.req("POST", "/api/manual-import/sweep", {});
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ running: false, imported: 1 });
    expect(tvFiles()).toHaveLength(1);
  });

  it("answers Import all matches before a long sweep finishes, then reports how it went", async () => {
    // Behind a reverse proxy a request that waits for minutes of copying ends in "Gateway Time-out".
    await owner.req("PUT", "/api/settings/media", { importMode: "copy" });
    for (const ep of ["01", "02"])
      put(`tv/Bluey.S01E${ep}.1080p.WEB-DL-GRP/Bluey.S01E${ep}.1080p.WEB-DL-GRP.mkv`);
    const wait = SWEEP_WAIT.ms;
    SWEEP_WAIT.ms = 0;
    try {
      const res = await owner.req("POST", "/api/manual-import/sweep", {});
      expect(res.statusCode).toBe(202);
      expect(res.json()).toMatchObject({ running: true });
      // Pressing again meanwhile joins the same run instead of starting another.
      expect((await owner.req("POST", "/api/manual-import/sweep", {})).statusCode).toBe(202);
      let status = (await owner.req("GET", "/api/manual-import/sweep")).json();
      for (let i = 0; status.running && i < 200; i++) {
        await new Promise((r) => setTimeout(r, 25));
        status = (await owner.req("GET", "/api/manual-import/sweep")).json();
      }
      expect(status).toMatchObject({ running: false, result: { imported: 2 }, error: null });
      expect(tvFiles()).toHaveLength(2);
    } finally {
      SWEEP_WAIT.ms = wait;
    }
  });

  it("lets other work run while it copies a backlog, and never runs twice at once", async () => {
    // Copying between two shares is the slow case: it must not hold up the server.
    await owner.req("PUT", "/api/settings/media", { importMode: "copy" });
    for (const ep of ["01", "02", "03"])
      put(`tv/Bluey.S01E${ep}.1080p.WEB-DL-GRP/Bluey.S01E${ep}.1080p.WEB-DL-GRP.mkv`);

    const order: string[] = [];
    const first = sweepDownloads(t.app.ctx);
    // Nothing was copied before the call returned: the copies happen in the background.
    expect(tvFiles()).toHaveLength(0);
    // A second sweep (Import now while the scheduled one runs) waits for the same run.
    expect(sweepDownloads(t.app.ctx, { now: true })).toBe(first);
    const sweep = first.then(() => order.push("sweep"));
    expect((await owner.req("GET", "/api/manual-import/sweep")).json()).toMatchObject({ running: true });
    await new Promise<void>((r) => setImmediate(r));
    order.push("other work");
    const res = await owner.req("GET", "/api/settings/media");
    expect(res.statusCode).toBe(200);
    order.push("request answered");
    await sweep;
    expect(order).toEqual(["other work", "request answered", "sweep"]);
    // Downloads → Import follows a long sweep through its status, after Import all matches has answered.
    const after = await owner.req("GET", "/api/manual-import/sweep");
    expect(after.json()).toMatchObject({ running: false, result: { imported: 3 }, error: null });
    expect(await first).toMatchObject({ imported: 3 });
    // Copied whole (no half-written ".partial" files left), and the downloads keep their copy.
    expect(tvFiles()).toHaveLength(3);
    expect(tvFiles().some((f) => f.endsWith(".partial"))).toBe(false);
    expect(fs.readdirSync(path.join(dl, "tv"))).toHaveLength(3);
  });

  it("never sweeps a downloads folder that holds a library folder", async () => {
    await owner.req("PUT", "/api/settings/media", { downloadsPath: media });
    fs.mkdirSync(path.join(media, "tv"), { recursive: true });
    put("../media/Bluey.S01E01.1080p.WEB-DL-GRP.mkv");
    expect(await sweepDownloads(t.app.ctx, { now: true })).toEqual({
      imported: 0,
      held: 0,
      cleaned: 0,
    });
  });
});
