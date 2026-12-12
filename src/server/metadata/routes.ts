import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { audit } from "../audit/log.js";
import { checkPosterUrl, posterValue } from "../collections/routes.js";
import { MEDIA_KINDS } from "../db/schema.js";
import { badRequest } from "../lib/errors.js";
import { parse } from "../lib/validate.js";
import { applyOverlays, overlaysRunning } from "../posters/overlays.js";
import {
  IMAGE_FIELDS,
  itemMetadataOf,
  libraryItem,
  mediaMetadata,
  setItemMetadata,
  setMediaMetadata,
  uploadItemImage,
  uploadMediaImage,
  type MetadataChange,
} from "./service.js";

const MAX_UPLOAD = 10 * 1024 * 1024;
const mediaParams = z.object({
  kind: z.enum(MEDIA_KINDS),
  tmdbId: z.coerce.number().int().positive(),
});
const itemParams = z.object({ id: z.coerce.number().int().positive() });
const fieldParam = z.object({ field: z.enum(IMAGE_FIELDS) });

/** Any field left out stays as it is; null (or an empty summary) goes back to what the provider has. */
const changeBody = z
  .object({
    overview: z
      .string()
      .trim()
      .max(5000)
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : v)),
    poster: posterValue.nullable().optional(),
    backdrop: posterValue.nullable().optional(),
  })
  .strict();

async function readChange(body: unknown): Promise<MetadataChange> {
  const change = parse(changeBody, body);
  await checkPosterUrl(change.poster);
  await checkPosterUrl(change.backdrop);
  return change;
}

function uploadOf(body: unknown): Buffer {
  if (!Buffer.isBuffer(body) || !body.length)
    throw badRequest("Send the image as the request body");
  return body;
}

/**
 * Writing your own summary, poster and backdrop for a title: the TMDB-matched pages (under
 * /api/media) and library titles with no match, like YouTube shows (under /api/library/items).
 * Managers can, as with posters.
 */
export async function metadataRoutes(app: FastifyInstance) {
  const ctx = app.ctx;
  // Images arrive as raw bytes; the type is checked from the content, not this header.
  for (const type of ["image/jpeg", "image/png", "image/webp"]) {
    app.addContentTypeParser(
      type,
      { parseAs: "buffer", bodyLimit: MAX_UPLOAD },
      (_req, body, done) => done(null, body),
    );
  }
  const redrawBadges = (p: { kind: "movie" | "show"; tmdbId: number }) => {
    if (!overlaysRunning(ctx))
      void applyOverlays(ctx, p).catch(() => undefined);
  };

  app.get(
    "/api/media/:kind/:tmdbId/details",
    { config: { access: "manager" } },
    async (req) => {
      const p = parse(mediaParams, req.params);
      return mediaMetadata(ctx, p.kind, p.tmdbId);
    },
  );

  app.patch(
    "/api/media/:kind/:tmdbId/details",
    { config: { access: "manager" } },
    async (req) => {
      const p = parse(mediaParams, req.params);
      const change = await readChange(req.body);
      const result = await setMediaMetadata(ctx, p.kind, p.tmdbId, change);
      audit(ctx.db, req, "metadata.changed", {
        target: `${p.kind}:${p.tmdbId}`,
        details: { fields: Object.keys(change), servers: result.servers },
      });
      if (change.poster !== undefined) redrawBadges(p);
      return { ...result, ...mediaMetadata(ctx, p.kind, p.tmdbId) };
    },
  );

  app.put(
    "/api/media/:kind/:tmdbId/details/:field",
    { config: { access: "manager" }, bodyLimit: MAX_UPLOAD },
    async (req) => {
      const p = parse(mediaParams, req.params);
      const { field } = parse(fieldParam, req.params);
      const result = await uploadMediaImage(
        ctx,
        p.kind,
        p.tmdbId,
        field,
        uploadOf(req.body),
      );
      audit(ctx.db, req, "metadata.changed", {
        target: `${p.kind}:${p.tmdbId}`,
        details: { fields: [field], upload: true, servers: result.servers },
      });
      if (field === "poster") redrawBadges(p);
      return { ...result, ...mediaMetadata(ctx, p.kind, p.tmdbId) };
    },
  );

  app.get(
    "/api/library/items/:id/details",
    { config: { access: "manager" } },
    async (req) => {
      const { id } = parse(itemParams, req.params);
      return itemMetadataOf(ctx, libraryItem(ctx, id));
    },
  );

  app.patch(
    "/api/library/items/:id/details",
    { config: { access: "manager" } },
    async (req) => {
      const { id } = parse(itemParams, req.params);
      const change = await readChange(req.body);
      const item = libraryItem(ctx, id);
      const result = await setItemMetadata(ctx, id, change);
      audit(ctx.db, req, "metadata.changed", {
        target: item.title,
        details: {
          server: item.server,
          fields: Object.keys(change),
          servers: result.servers,
        },
      });
      return { ...result, ...itemMetadataOf(ctx, item) };
    },
  );

  app.put(
    "/api/library/items/:id/details/:field",
    { config: { access: "manager" }, bodyLimit: MAX_UPLOAD },
    async (req) => {
      const { id } = parse(itemParams, req.params);
      const { field } = parse(fieldParam, req.params);
      const item = libraryItem(ctx, id);
      const result = await uploadItemImage(ctx, id, field, uploadOf(req.body));
      audit(ctx.db, req, "metadata.changed", {
        target: item.title,
        details: {
          server: item.server,
          fields: [field],
          upload: true,
          servers: result.servers,
        },
      });
      return { ...result, ...itemMetadataOf(ctx, item) };
    },
  );
}
