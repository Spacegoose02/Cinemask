import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { libraryItems } from "../src/server/db/schema.js";
import { refreshMetadata } from "../src/server/library/service.js";
import { fakeFetch, PLEX, plexRoutes, tmdbRoutes } from "./fakes.js";
import { Client, createUser, makeApp, setupOwner } from "./helpers.js";

const PNG = await sharp({
  create: { width: 400, height: 600, channels: 3, background: "#a33" },
})
  .png()
  .toBuffer();
const WIDE = await sharp({
  create: { width: 1280, height: 720, channels: 3, background: "#3a3" },
})
  .webp()
  .toBuffer();
// Right magic bytes, but not a picture anyone can decode.
const BROKEN_PNG = Buffer.concat([
  PNG.subarray(0, 16),
  Buffer.from("not really an image"),
]);

describe("custom summaries and artwork", () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  let owner: Client;
  let manager: Client;
  let user: Client;
  let itemId: number;
  const plexUploads: string[] = [];
  const png = { headers: { "content-type": "image/png" } };

  beforeAll(async () => {
    t = await makeApp();
    owner = await setupOwner(t.app);
    for (const [name, role] of [
      ["meta-manager", "manager"],
      ["meta-user", "user"],
    ] as const) {
      const u = await createUser(owner, name, role);
      const c = new Client(t.app);
      await c.login(name, u.password);
      if (role === "manager") manager = c;
      else user = c;
    }
    fakeFetch({
      ...tmdbRoutes,
      ...plexRoutes,
      [`${PLEX}/library/metadata/`]: (url: URL, init?: RequestInit) => {
        if (init?.method === "POST") plexUploads.push(url.pathname);
        return new Response("", { status: 200 });
      },
    });
    await owner.req("PUT", "/api/settings/metadata", { tmdbApiKey: "k" });
    await owner.req("PUT", "/api/settings/plex", {
      enabled: true,
      url: PLEX,
      token: "plex-token",
    });
    // A YouTube channel on Plex: no TMDB match, so no poster or summary.
    itemId = t.app.ctx.db
      .insert(libraryItems)
      .values({
        server: "plex",
        externalKey: "777",
        kind: "show",
        title: "Mike Okay",
        year: 2026,
      })
      .returning()
      .get().id;
    await refreshMetadata(t.app.ctx, "movie", 116149);
  });
  afterAll(async () => t.close());

  const base = () => `/api/library/items/${itemId}/details`;
  const libraryCard = async () =>
    (
      (await user.req("GET", "/api/library?unmatched=1")).json().items as {
        title: string;
        posterPath: string | null;
      }[]
    ).find((i) => i.title === "Mike Okay");

  it("lets managers edit, and nobody below", async () => {
    expect((await user.req("GET", base())).statusCode).toBe(403);
    expect(
      (await user.req("PATCH", base(), { overview: "x" })).statusCode,
    ).toBe(403);
    expect(
      (await user.req("PUT", `${base()}/poster`, PNG, png)).statusCode,
    ).toBe(403);
    expect(
      (
        await user.req("PATCH", "/api/media/movie/116149/details", {
          overview: "x",
        })
      ).statusCode,
    ).toBe(403);
    expect((await manager.req("GET", base())).json()).toEqual({
      overview: null,
      poster: null,
      backdrop: null,
    });
  });

  it("gives a title with no TMDB match a summary, poster and backdrop, and sends the poster to Plex", async () => {
    const saved = await manager.req("PATCH", base(), {
      overview: "  A man reviews things.\nWeekly.  ",
      backdrop: "/yt-backdrop.jpg",
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({
      overview: "A man reviews things.\nWeekly.",
      backdrop: "/yt-backdrop.jpg",
      poster: null,
    });
    const up = await manager.req("PUT", `${base()}/poster`, PNG, png);
    expect(up.statusCode).toBe(200);
    expect(up.json().servers).toEqual([{ server: "plex", ok: true }]);
    expect(plexUploads).toContain("/library/metadata/777/posters");
    const posterValue = up.json().poster as string;
    expect(posterValue).toMatch(/^local:item-poster-plex-[\w-]+\.jpg$/);

    const page = (await user.req("GET", `/api/library/items/${itemId}`)).json();
    expect(page).toMatchObject({
      overview: "A man reviews things.\nWeekly.",
      backdropPath: "/yt-backdrop.jpg",
      posterPath: posterValue,
    });
    expect((await libraryCard())?.posterPath).toBe(posterValue);
    const img = await user.req(
      "GET",
      `/api/images?src=${encodeURIComponent(posterValue)}`,
    );
    expect(img.statusCode).toBe(200);
    expect(img.headers["content-type"]).toBe("image/jpeg");
    const audit = t.app.ctx.dbHandle.sqlite
      .prepare(`SELECT action FROM audit_log WHERE action = 'metadata.changed'`)
      .all();
    expect(audit.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps what was written when library sync replaces the rows", async () => {
    const db = t.app.ctx.db;
    db.delete(libraryItems).run();
    itemId = db
      .insert(libraryItems)
      .values({
        server: "plex",
        externalKey: "777",
        kind: "show",
        title: "Mike Okay",
        year: 2026,
      })
      .returning()
      .get().id;
    expect(
      (await user.req("GET", `/api/library/items/${itemId}`)).json().overview,
    ).toBe("A man reviews things.\nWeekly.");
    expect((await libraryCard())?.posterPath).toMatch(/^local:/);
  });

  it("refuses uploads that are not real JPEG, PNG or WebP pictures, and bad input", async () => {
    expect(
      (
        await manager.req(
          "PUT",
          `${base()}/poster`,
          Buffer.from('<svg onload="alert(1)"/>'),
          png,
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (await manager.req("PUT", `${base()}/poster`, BROKEN_PNG, png))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await manager.req("PUT", `${base()}/poster`, Buffer.from("hello"), {
          headers: { "content-type": "text/plain" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await manager.req(
          "PUT",
          `${base()}/poster`,
          Buffer.alloc(11 * 1024 * 1024),
          png,
        )
      ).statusCode,
    ).toBe(413);
    expect(
      (await manager.req("PUT", `${base()}/logo`, PNG, png)).statusCode,
    ).toBe(400);
    expect(
      (await manager.req("PATCH", base(), { overview: "x".repeat(5001) }))
        .statusCode,
    ).toBe(400);
    expect(
      (await manager.req("PATCH", base(), { poster: "javascript:alert(1)" }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await manager.req("PATCH", base(), {
          poster: "https://127.0.0.1/x.jpg",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await manager.req("PATCH", base(), { title: "Renamed" })).statusCode,
    ).toBe(400);
    expect(
      (
        await manager.req("PATCH", "/api/library/items/999999/details", {
          overview: "x",
        })
      ).statusCode,
    ).toBe(404);
  });

  it("removes a picture and its file, and forgets a title once everything is cleared", async () => {
    const dir = path.join(t.dir, "posters");
    expect(fs.readdirSync(dir).some((f) => f.startsWith("item-poster-"))).toBe(
      true,
    );
    expect(
      (await manager.req("PATCH", base(), { poster: null })).json().poster,
    ).toBeNull();
    expect(fs.readdirSync(dir).some((f) => f.startsWith("item-poster-"))).toBe(
      false,
    );
    await manager.req("PATCH", base(), { overview: "", backdrop: null });
    expect(
      t.app.ctx.dbHandle.sqlite
        .prepare("SELECT count(*) AS n FROM item_metadata")
        .get(),
    ).toEqual({ n: 0 });
    expect(
      (await user.req("GET", `/api/library/items/${itemId}`)).json(),
    ).toMatchObject({ overview: null, posterPath: null, backdropPath: null });
  });

  it("overrides TMDB’s summary and backdrop on a matched title, through metadata refreshes", async () => {
    const url = "/api/media/movie/116149/details";
    expect(
      (await manager.req("PATCH", url, { overview: "Our family favourite." }))
        .statusCode,
    ).toBe(200);
    const up = await manager.req("PUT", `${url}/backdrop`, WIDE, {
      headers: { "content-type": "image/webp" },
    });
    expect(up.statusCode).toBe(200);
    const backdrop = up.json().backdrop as string;
    expect(backdrop).toMatch(/^local:backdrop-movie-116149-[\w-]+\.jpg$/);
    const check = async () =>
      (await user.req("GET", "/api/media/movie/116149")).json();
    expect(await check()).toMatchObject({
      overview: "Our family favourite.",
      backdropPath: backdrop,
      custom: { overview: true, backdrop: true, poster: false },
    });
    await refreshMetadata(t.app.ctx, "movie", 116149, true);
    expect(await check()).toMatchObject({
      overview: "Our family favourite.",
      backdropPath: backdrop,
    });
    await manager.req("PATCH", url, { overview: null, backdrop: null });
    expect(await check()).toMatchObject({
      overview: "A bear in London.",
      backdropPath: "/b.jpg",
      custom: { overview: false, backdrop: false },
    });
    expect(
      fs
        .readdirSync(path.join(t.dir, "posters"))
        .some((f) => f.startsWith("backdrop-")),
    ).toBe(false);
  });
});
