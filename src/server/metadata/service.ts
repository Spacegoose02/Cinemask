import { and, eq } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { AppContext } from "../context.js";
import {
  itemMetadata,
  libraryItems,
  media,
  type MediaKind,
} from "../db/schema.js";
import { HttpError } from "../lib/errors.js";
import { randomToken } from "../security/crypto.js";
import {
  applyPoster,
  postersDir,
  pushPoster,
  removeLocal,
  resetPoster,
  sniffImage,
  type ApplyResult,
} from "../posters/service.js";

/**
 * Summary, poster and backdrop written in the app, for titles the metadata providers know nothing
 * about (YouTube shows on Plex, home videos) or describe badly. A TMDB-matched title keeps them on
 * its media row; an unmatched library title keeps them in item_metadata. Neither is touched by
 * metadata refreshes or library sync.
 */

export const IMAGE_FIELDS = ["poster", "backdrop"] as const;
export type ImageField = (typeof IMAGE_FIELDS)[number];

export interface CustomMetadata {
  overview: string | null;
  poster: string | null;
  backdrop: string | null;
}

export interface MetadataChange {
  overview?: string | null;
  poster?: string | null;
  backdrop?: string | null;
}

/** Largest picture kept, per field. Bigger uploads are shrunk to fit. */
const MAX_SIZE: Record<ImageField, { width: number; height: number }> = {
  poster: { width: 2000, height: 3000 },
  backdrop: { width: 3840, height: 2160 },
};

/**
 * Checks an upload really is a JPEG, PNG or WebP picture (by its bytes, then by decoding it), and
 * re-encodes it as a JPEG. Re-encoding drops anything riding along in the file, such as EXIF
 * location data or a script tacked onto the end, and keeps huge pictures to a sensible size.
 */
export async function cleanImage(
  data: Buffer,
  field: ImageField,
): Promise<Buffer> {
  if (!sniffImage(data))
    throw new HttpError(400, "Upload a JPEG, PNG or WebP image", "bad_request");
  try {
    const img = sharp(data, { limitInputPixels: 50_000_000 });
    const meta = await img.metadata();
    if (!meta.width || !meta.height) throw new Error("no size");
    return await img
      .rotate()
      .resize({ ...MAX_SIZE[field], fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer();
  } catch {
    throw new HttpError(400, "That image could not be read", "bad_request");
  }
}

function saveImage(ctx: AppContext, prefix: string, data: Buffer): string {
  const dir = postersDir(ctx);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${prefix}-${randomToken(6)}.jpg`;
  fs.writeFileSync(path.join(dir, name), data);
  return `local:${name}`;
}

// ---------------- TMDB-matched titles ----------------

function mediaRow(ctx: AppContext, kind: MediaKind, tmdbId: number) {
  const row = ctx.db
    .select()
    .from(media)
    .where(and(eq(media.kind, kind), eq(media.tmdbId, tmdbId)))
    .get();
  if (!row) throw new HttpError(404, "Title not found", "not_found");
  return row;
}

export function mediaMetadata(
  ctx: AppContext,
  kind: MediaKind,
  tmdbId: number,
): CustomMetadata {
  const row = mediaRow(ctx, kind, tmdbId);
  return {
    overview: row.overviewOverride,
    poster: row.posterOverride,
    backdrop: row.backdropOverride,
  };
}

/** The poster goes through the poster picker's path, so Plex and Jellyfin get it too. */
export async function setMediaMetadata(
  ctx: AppContext,
  kind: MediaKind,
  tmdbId: number,
  change: MetadataChange,
): Promise<ApplyResult> {
  const row = mediaRow(ctx, kind, tmdbId);
  const set: Partial<typeof media.$inferInsert> = {};
  if (change.overview !== undefined) set.overviewOverride = change.overview;
  if (
    change.backdrop !== undefined &&
    change.backdrop !== row.backdropOverride
  ) {
    removeLocal(ctx, row.backdropOverride);
    set.backdropOverride = change.backdrop;
  }
  if (Object.keys(set).length)
    ctx.db.update(media).set(set).where(eq(media.id, row.id)).run();
  if (change.poster === null) resetPoster(ctx, kind, tmdbId);
  else if (change.poster !== undefined && change.poster !== row.posterOverride)
    return applyPoster(ctx, kind, tmdbId, { value: change.poster });
  return { servers: [] };
}

export async function uploadMediaImage(
  ctx: AppContext,
  kind: MediaKind,
  tmdbId: number,
  field: ImageField,
  data: Buffer,
): Promise<ApplyResult> {
  const row = mediaRow(ctx, kind, tmdbId);
  const clean = await cleanImage(data, field);
  if (field === "poster")
    return applyPoster(ctx, kind, tmdbId, { data: clean });
  const value = saveImage(ctx, `backdrop-${kind}-${tmdbId}`, clean);
  removeLocal(ctx, row.backdropOverride);
  ctx.db
    .update(media)
    .set({ backdropOverride: value })
    .where(eq(media.id, row.id))
    .run();
  return { servers: [] };
}

// ---------------- Library titles with no TMDB match ----------------

export function libraryItem(ctx: AppContext, id: number) {
  const item = ctx.db
    .select()
    .from(libraryItems)
    .where(eq(libraryItems.id, id))
    .get();
  if (!item) throw new HttpError(404, "Library item not found", "not_found");
  return item;
}

const itemKey = (item: {
  server: (typeof itemMetadata.$inferSelect)["server"];
  externalKey: string;
}) =>
  and(
    eq(itemMetadata.server, item.server),
    eq(itemMetadata.externalKey, item.externalKey),
  );

export function itemMetadataOf(
  ctx: AppContext,
  item: typeof libraryItems.$inferSelect,
): CustomMetadata {
  const row = ctx.db.select().from(itemMetadata).where(itemKey(item)).get();
  return {
    overview: row?.overview ?? null,
    poster: row?.poster ?? null,
    backdrop: row?.backdrop ?? null,
  };
}

function writeItem(
  ctx: AppContext,
  item: typeof libraryItems.$inferSelect,
  change: MetadataChange,
) {
  const before = itemMetadataOf(ctx, item);
  const next = {
    ...before,
    ...Object.fromEntries(
      Object.entries(change).filter(([, v]) => v !== undefined),
    ),
  } as CustomMetadata;
  for (const f of IMAGE_FIELDS)
    if (next[f] !== before[f]) removeLocal(ctx, before[f]);
  if (!next.overview && !next.poster && !next.backdrop) {
    ctx.db.delete(itemMetadata).where(itemKey(item)).run();
    return;
  }
  const values = { ...next, updatedAt: Date.now() };
  ctx.db
    .insert(itemMetadata)
    .values({ server: item.server, externalKey: item.externalKey, ...values })
    .onConflictDoUpdate({
      target: [itemMetadata.server, itemMetadata.externalKey],
      set: values,
    })
    .run();
}

/** A new poster is also sent to the media server the title is on, so it shows there too. */
export async function setItemMetadata(
  ctx: AppContext,
  id: number,
  change: MetadataChange,
): Promise<ApplyResult> {
  const item = libraryItem(ctx, id);
  const before = itemMetadataOf(ctx, item);
  writeItem(ctx, item, change);
  if (change.poster && change.poster !== before.poster)
    return pushPoster(ctx, [item], change.poster, null);
  return { servers: [] };
}

export async function uploadItemImage(
  ctx: AppContext,
  id: number,
  field: ImageField,
  data: Buffer,
): Promise<ApplyResult> {
  const item = libraryItem(ctx, id);
  const clean = await cleanImage(data, field);
  const value = saveImage(ctx, `item-${field}-${item.server}`, clean);
  writeItem(ctx, item, { [field]: value });
  if (field === "poster")
    return pushPoster(ctx, [item], value, { data: clean, type: "image/jpeg" });
  return { servers: [] };
}
