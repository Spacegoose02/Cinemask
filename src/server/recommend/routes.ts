import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AssistantError } from "../assistant/providers.js";
import { ASSISTANT_NAME } from "../assistant/service.js";
import { hasRole } from "../auth/guard.js";
import { lists, MEDIA_KINDS } from "../db/schema.js";
import { upstream } from "../library/routes.js";
import { badRequest, forbidden, HttpError, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { aiRecommend } from "./ai.js";
import {
  favoriteSeeds,
  listSeeds,
  MAX_SEEDS,
  pickedSeeds,
  recommend,
  type Seed,
} from "./service.js";

const titleRef = z.object({
  kind: z.enum(MEDIA_KINDS),
  tmdbId: z.number().int().positive().max(1e10),
});

/** "movie:603,show:1399" in a query string: the titles a person picked as favorites or wants more like. */
const titleRefs = z
  .string()
  .max(400)
  .transform((v) => v.split(",").filter(Boolean))
  .pipe(
    z
      .array(
        z
          .string()
          .regex(
            /^(movie|show):[1-9]\d{0,9}$/,
            "Titles look like movie:603 or show:1399",
          ),
      )
      .min(1)
      .max(MAX_SEEDS),
  )
  .transform((refs) =>
    refs.map((r) =>
      titleRef.parse({
        kind: r.split(":")[0],
        tmdbId: Number(r.split(":")[1]),
      }),
    ),
  );

const bool = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((v) => v === true || v === "true" || v === "1")
  .optional();

/** Where recommendations start: the person's favorites and watchlist, a shared list, or titles they pick. */
const source = (
  titles: z.ZodType<{ kind: (typeof MEDIA_KINDS)[number]; tmdbId: number }[]>,
) =>
  z.discriminatedUnion("from", [
    z.object({ from: z.literal("favorites") }),
    z.object({
      from: z.literal("list"),
      list: z.coerce.number().int().positive(),
    }),
    z.object({ from: z.literal("titles"), titles }),
  ]);
const getQuery = z.intersection(
  source(titleRefs),
  z.object({ kind: z.enum(MEDIA_KINDS).optional(), hideOnServer: bool }),
);
const aiBody = z.intersection(
  source(z.array(titleRef).max(MAX_SEEDS)),
  z.object({
    kind: z.enum(MEDIA_KINDS).optional(),
    hideOnServer: bool,
    /** What the person is in the mood for, in their own words. */
    prompt: z.string().trim().max(500).optional(),
  }),
);

export async function recommendRoutes(app: FastifyInstance) {
  const ctx = app.ctx;

  const seedsFor = async (
    req: FastifyRequest,
    q: z.infer<ReturnType<typeof source>>,
  ): Promise<Seed[]> => {
    if (q.from === "list") {
      // Lists are shared with everyone who can sign in, like /api/lists/:id/items.
      if (
        !ctx.db
          .select({ id: lists.id })
          .from(lists)
          .where(eq(lists.id, q.list))
          .get()
      )
        throw notFound("List not found");
      return listSeeds(ctx, q.list);
    }
    if (q.from === "titles") return pickedSeeds(ctx, q.titles);
    return favoriteSeeds(ctx, req.user!.id);
  };

  /** Recommendations pooled from TMDB: free, quick, and always available with a TMDB key. */
  app.get(
    "/api/recommendations",
    { config: { access: "user" } },
    async (req) => {
      const q = parse(getQuery, {
        from: "favorites",
        ...(req.query as object),
      });
      const seeds = await seedsFor(req, q);
      return upstream(() =>
        recommend(ctx, req.user!.id, seeds, {
          kind: q.kind,
          hideOnServer: q.hideOnServer,
        }),
      );
    },
  );

  /** Whether this person may ask the assistant's model for picks (Settings → Assistant, and its lowest role). */
  app.get(
    "/api/recommendations/ai",
    { config: { access: "user" } },
    async (req) => {
      const s = ctx.settings.get("assistant");
      return {
        available: s.enabled && hasRole(req.user!.role, s.minRole),
        name: ASSISTANT_NAME,
      };
    },
  );

  /**
   * Picks chosen by the assistant's model, each with a reason. POST because every call costs a model
   * request; session-only and rate limited like the assistant's chat.
   */
  app.post(
    "/api/recommendations/ai",
    {
      config: {
        access: "user",
        apiKey: false,
        rateLimit: { max: 10, timeWindow: "1 minute" },
      },
    },
    async (req) => {
      const s = ctx.settings.get("assistant");
      if (!s.enabled || !hasRole(req.user!.role, s.minRole))
        throw forbidden(`${ASSISTANT_NAME} isn't available to you`);
      const body = parse(aiBody, req.body);
      const seeds = await seedsFor(req, body);
      if (!seeds.length && !body.prompt)
        throw badRequest(
          "Add a few titles you love, pick a list, or describe what you’re in the mood for",
        );
      try {
        return await upstream(() =>
          aiRecommend(app, req.user!.id, seeds, {
            kind: body.kind,
            prompt: body.prompt,
            hideOnServer: body.hideOnServer,
          }),
        );
      } catch (err) {
        if (err instanceof AssistantError)
          throw new HttpError(502, err.message, "assistant");
        throw err;
      }
    },
  );
}
