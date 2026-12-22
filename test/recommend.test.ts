import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Client, createUser, makeApp, setupOwner } from "./helpers.js";
import { fakeFetch, tmdbRoutes } from "./fakes.js";
import { parsePicks } from "../src/server/recommend/ai.js";
import { score, spread } from "../src/server/recommend/service.js";

const TMDB = "https://api.themoviedb.org/3";
const OLLAMA = "http://ollama.local:11434";
const PADDINGTON = 116149;
const TOY_STORY = 120;

const film = (
  id: number,
  title: string,
  year: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  title,
  release_date: `${year}-06-01`,
  poster_path: `/${id}.jpg`,
  vote_average: 7,
  original_language: "en",
  ...extra,
});
const A = film(1, "Arthur Christmas", 2011);
const B = film(2, "Shaun the Sheep Movie", 2015);
const C = film(3, "Chicken Run", 2000);
const D = film(4, "Monsters, Inc.", 2001);
const E = film(5, "A Bug’s Life", 1998);
const FOREIGN = film(6, "Ernest & Celestine", 2012, {
  original_language: "fr",
});

let t: Awaited<ReturnType<typeof makeApp>>;
let owner: Client;
let kid: Client;
let script: unknown[];
let seen: { messages: { role: string; content: string }[]; tools?: unknown }[];

beforeAll(async () => {
  t = await makeApp();
  owner = await setupOwner(t.app);
  const u = await createUser(owner, "kid", "user");
  kid = new Client(t.app);
  await kid.login("kid", u.password);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await t.close();
});
beforeEach(async () => {
  script = [];
  seen = [];
  fakeFetch({
    ...tmdbRoutes,
    [`${TMDB}/movie/${PADDINGTON}/recommendations`]: () => ({
      page: 1,
      total_pages: 1,
      results: [A, B, C, FOREIGN],
    }),
    [`${TMDB}/movie/${TOY_STORY}`]: () => ({
      id: TOY_STORY,
      title: "Toy Story 2",
      release_date: "1999-11-24",
      genres: [],
    }),
    // Few recommendations: TMDB's "similar" fills in.
    [`${TMDB}/movie/${TOY_STORY}/recommendations`]: () => ({
      page: 1,
      total_pages: 1,
      results: [D, B],
    }),
    [`${TMDB}/movie/${TOY_STORY}/similar`]: () => ({
      page: 1,
      total_pages: 1,
      results: [E, B],
    }),
    [`${TMDB}/search/movie`]: (url) => ({
      page: 1,
      total_pages: 1,
      results:
        url.searchParams.get("query") === "Ratatouille"
          ? [film(2062, "Ratatouille", 2007)]
          : [],
    }),
    [`${OLLAMA}/api/chat`]: (_url, init) => {
      seen.push(JSON.parse(String(init?.body)));
      return (
        script.shift() ?? {
          message: { role: "assistant", content: "no idea" },
          done_reason: "stop",
        }
      );
    },
  });
  await owner.req("PUT", "/api/settings/metadata", { tmdbApiKey: "k" });
});

describe("scoring", () => {
  it("ranks titles several favorites agree on first, and leaves out the favorites", () => {
    const seeds = [
      {
        kind: "movie" as const,
        tmdbId: 10,
        title: "One",
        year: null,
        weight: 1,
      },
      {
        kind: "movie" as const,
        tmdbId: 11,
        title: "Two",
        year: null,
        weight: 1,
      },
    ];
    const ranked = score(
      seeds,
      [
        { seed: seeds[0]!, results: [A, B, { ...film(11, "Two", 2000) }] },
        { seed: seeds[1]!, results: [B, B, C] },
      ],
      new Set(["movie:3"]),
    );
    expect(ranked.map((r) => r.result.id)).toEqual([2, 1]);
    // Listed twice under one favorite, it still counts that favorite once.
    expect(ranked[0]!.because).toEqual(["Two", "One"]);
  });

  it("samples a long list across its whole length", () => {
    expect(spread([...Array(100).keys()], 4)).toEqual([0, 25, 50, 75]);
    expect(spread([1, 2], 4)).toEqual([1, 2]);
  });
});

describe("GET /api/recommendations", () => {
  it("recommends from titles the person picks, with what each is because of", async () => {
    const res = await kid.req(
      "GET",
      `/api/recommendations?from=titles&titles=movie:${PADDINGTON},movie:${TOY_STORY}`,
    );
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.seeds.map((s: { title: string }) => s.title)).toEqual([
      "Paddington",
      "Toy Story 2",
    ]);
    expect(body.results[0]).toMatchObject({
      tmdbId: 2,
      title: "Shaun the Sheep Movie",
      because: ["Paddington", "Toy Story 2"],
    });
    const ids = body.results.map((r: { tmdbId: number }) => r.tmdbId);
    expect(ids).toEqual(expect.arrayContaining([1, 3, 4, 5]));
    expect(ids).not.toContain(PADDINGTON);
    expect(body.results[0].availability.status).toBe("not_on_server");
  });

  it('follows the person’s "Only show titles in" language', async () => {
    const all = (
      await kid.req(
        "GET",
        `/api/recommendations?from=titles&titles=movie:${PADDINGTON}`,
      )
    ).json();
    expect(all.results.map((r: { tmdbId: number }) => r.tmdbId)).toContain(6);
    await kid.req("PUT", "/api/auth/title-language", { choice: "en" });
    const english = (
      await kid.req(
        "GET",
        `/api/recommendations?from=titles&titles=movie:${PADDINGTON}`,
      )
    ).json();
    await kid.req("PUT", "/api/auth/title-language", { choice: null });
    expect(
      english.results.map((r: { tmdbId: number }) => r.tmdbId),
    ).not.toContain(6);
  });

  it("uses favorites and leaves out what the person already rated", async () => {
    expect((await kid.req("GET", "/api/recommendations")).json()).toEqual({
      seeds: [],
      results: [],
    });
    expect(
      (await kid.req("PUT", `/api/ratings/movie/${PADDINGTON}`, { stars: 5 }))
        .statusCode,
    ).toBe(200);
    expect(
      (await kid.req("PUT", "/api/ratings/movie/3", { stars: 2 })).statusCode,
    ).not.toBe(500);
    const body = (
      await kid.req("GET", "/api/recommendations?from=favorites")
    ).json();
    expect(body.seeds).toEqual([
      { kind: "movie", tmdbId: PADDINGTON, title: "Paddington", year: 2014 },
    ]);
    expect(body.results.map((r: { tmdbId: number }) => r.tmdbId)).toEqual(
      expect.arrayContaining([1, 2]),
    );
    // Only shows asked for: a movie favorite gives nothing.
    expect(
      (
        await kid.req("GET", "/api/recommendations?from=favorites&kind=show")
      ).json().results,
    ).toEqual([]);
  });

  it("recommends from a shared list, and 404s for one that does not exist", async () => {
    const db = t.app.ctx.dbHandle.sqlite;
    const id = Number(
      db
        .prepare(
          `INSERT INTO lists (name, source, created_at) VALUES ('Family', 'tmdb_list', 0)`,
        )
        .run().lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO list_items (list_id, kind, tmdb_id, title, year, position) VALUES (?, 'movie', ?, 'Toy Story 2', 1999, 0)`,
    ).run(id, TOY_STORY);
    const body = (
      await kid.req("GET", `/api/recommendations?from=list&list=${id}`)
    ).json();
    expect(body.seeds).toEqual([
      { kind: "movie", tmdbId: TOY_STORY, title: "Toy Story 2", year: 1999 },
    ]);
    expect(body.results.map((r: { tmdbId: number }) => r.tmdbId)).toEqual(
      expect.arrayContaining([4, 5]),
    );
    expect(
      (await kid.req("GET", "/api/recommendations?from=list&list=9999"))
        .statusCode,
    ).toBe(404);
  });

  it("rejects malformed titles and too many of them", async () => {
    expect(
      (
        await kid.req(
          "GET",
          "/api/recommendations?from=titles&titles=movie:abc",
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (await kid.req("GET", "/api/recommendations?from=titles&titles=person:5"))
        .statusCode,
    ).toBe(400);
    const many = Array.from({ length: 13 }, (_, i) => `movie:${i + 1}`).join(
      ",",
    );
    expect(
      (await kid.req("GET", `/api/recommendations?from=titles&titles=${many}`))
        .statusCode,
    ).toBe(400);
    expect(
      (await new Client(t.app).req("GET", "/api/recommendations")).statusCode,
    ).toBe(401);
  });
});

describe("AI recommendations", () => {
  const ask = (body: unknown) =>
    kid.req("POST", "/api/recommendations/ai", body);

  it("is only offered once the assistant is turned on for the person’s role", async () => {
    expect(
      (await kid.req("GET", "/api/recommendations/ai")).json(),
    ).toMatchObject({ available: false });
    expect(
      (
        await ask({
          from: "titles",
          titles: [{ kind: "movie", tmdbId: PADDINGTON }],
        })
      ).statusCode,
    ).toBe(403);
    await owner.req("PUT", "/api/settings/assistant", {
      enabled: true,
      provider: "ollama",
      ollamaUrl: OLLAMA,
      minRole: "manager",
    });
    expect(
      (
        await ask({
          from: "titles",
          titles: [{ kind: "movie", tmdbId: PADDINGTON }],
        })
      ).statusCode,
    ).toBe(403);
    await owner.req("PUT", "/api/settings/assistant", { minRole: "user" });
    expect(
      (await kid.req("GET", "/api/recommendations/ai")).json(),
    ).toMatchObject({ available: true, name: "Buster" });
    expect(seen).toEqual([]);
  });

  it("matches every pick to a real TMDB title and drops made-up ones and favorites", async () => {
    script.push({
      message: {
        role: "assistant",
        content:
          'Here you go!\n```json\n{"picks":[' +
          '{"title":"Shaun the Sheep Movie","year":2015,"kind":"movie","reason":"More Aardman charm."},' +
          '{"title":"Ratatouille","year":2007,"kind":"movie","reason":"A small hero in a big city."},' +
          '{"title":"Totally Made Up Film","year":2020,"kind":"movie","reason":"?"},' +
          '{"title":"Toy Story 2","year":1999,"kind":"movie","reason":"Already a favorite."}' +
          "]}\n```",
      },
      done_reason: "stop",
    });
    const res = await ask({
      from: "titles",
      titles: [{ kind: "movie", tmdbId: TOY_STORY }],
      prompt: "Something cosy for a snowy evening",
    });
    expect(res.statusCode).toBe(200);
    expect(
      res
        .json()
        .results.map((r: { title: string; reason: string }) => [
          r.title,
          r.reason,
        ]),
    ).toEqual([
      ["Shaun the Sheep Movie", "More Aardman charm."],
      ["Ratatouille", "A small hero in a big city."],
    ]);
    // The model saw the favorites, TMDB's candidates and the request as data, and got no tools.
    const prompt = seen[0]!.messages.map((m) => m.content).join("\n");
    expect(prompt).toContain("<favorites>\n- Toy Story 2 (1999), movie");
    expect(prompt).toContain("Monsters, Inc. (2001), movie");
    expect(prompt).toContain(
      "<request>Something cosy for a snowy evening</request>",
    );
    expect(seen[0]!.tools).toBeUndefined();
  });

  it("needs something to go on, and says so when the model gives nothing usable", async () => {
    const other = await createUser(owner, "empty", "user");
    const c = new Client(t.app);
    await c.login("empty", other.password);
    expect(
      (await c.req("POST", "/api/recommendations/ai", { from: "favorites" }))
        .statusCode,
    ).toBe(400);
    const res = await c.req("POST", "/api/recommendations/ai", {
      from: "favorites",
      prompt: "Funny heist movies",
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toMatch(/didn't come back with any picks/);
  });
});

describe("parsePicks", () => {
  it("keeps well-formed picks of the asked kind and trims long text", () => {
    const text = JSON.stringify({
      picks: [
        { title: "Bluey", kind: "tv", year: 2018, reason: "x".repeat(400) },
        { title: "Up", kind: "movie" },
        { kind: "movie" },
        "junk",
      ],
    });
    expect(parsePicks(text)).toEqual([
      { title: "Bluey", kind: "show", year: 2018, reason: "x".repeat(300) },
      { title: "Up", kind: "movie", year: null, reason: "" },
    ]);
    expect(parsePicks(text, "movie").map((p) => p.title)).toEqual(["Up"]);
    expect(parsePicks("not json at all")).toEqual([]);
  });
});
