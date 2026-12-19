import { and, eq, isNotNull } from 'drizzle-orm';
import path from 'node:path';
import type { AppContext } from '../context.js';
import { libraryItems, monitored } from '../db/schema.js';
import { BingeBanditClient } from '../integrations/bingebandit.js';
import { JellyfinClient } from '../integrations/jellyfin.js';
import { PlexClient } from '../integrations/plex.js';
import { mediaServers } from '../library/service.js';
import { parseRelease, type ParsedRelease } from './parser.js';

/** The label (Plex, BingeBandit) or tag (Jellyfin, Emby) put on movies whose file was recorded in a cinema. */
export const THEATER_LABEL = 'Theater copy';

const KIND_NAME: Record<NonNullable<ParsedRelease['theatrical']>, string> = { cam: 'CAM', telesync: 'Telesync', telecine: 'Telecine', screener: 'Screener' };

/** The edition BingeBandit shows beside the title, like "Theater copy (Telesync)". */
export const theaterEdition = (kind: NonNullable<ParsedRelease['theatrical']>) => `${THEATER_LABEL} (${KIND_NAME[kind]})`;
const isTheaterEdition = (edition: string) => edition.toLowerCase().startsWith(THEATER_LABEL.toLowerCase());

/** Whether a movie's file is a CAM, telesync, telecine or screener copy, by its release name or else its file name. */
export function theaterCopyOf(fileRelease: string | null, filePath: string | null): ParsedRelease['theatrical'] {
  if (fileRelease) return parseRelease(fileRelease).theatrical;
  return filePath ? parseRelease(path.parse(filePath).name).theatrical : null;
}

/**
 * Labels the movies whose file Cinemask knows is a theater copy on every media server, and takes the
 * label off again once a proper release has replaced it. BingeBandit also gets it as the edition, which
 * it shows beside the title. Runs after each library sync, so it reads the labels the servers just
 * reported and writes only where they're wrong. Movies Cinemask has no file for are left alone.
 */
export async function labelTheaterCopies(ctx: AppContext): Promise<{ labelled: number; cleared: number; errors: string[] }> {
  const result = { labelled: 0, cleared: 0, errors: [] as string[] };
  const want = new Map<number, ParsedRelease['theatrical']>();
  for (const m of ctx.db.select().from(monitored).where(and(eq(monitored.kind, 'movie'), isNotNull(monitored.filePath))).all()) {
    want.set(m.tmdbId, theaterCopyOf(m.fileRelease, m.filePath));
  }
  if (!want.size) return result;
  for (const { server, client } of mediaServers(ctx)) {
    const items = ctx.db
      .select()
      .from(libraryItems)
      .where(and(eq(libraryItems.server, server), eq(libraryItems.kind, 'movie'), isNotNull(libraryItems.tmdbId)))
      .all()
      .filter((i) => want.has(i.tmdbId!));
    for (const item of items) {
      const kind = want.get(item.tmdbId!) ?? null;
      const labels = item.labels ? (JSON.parse(item.labels) as string[]) : [];
      const has = labels.some((l) => l.toLowerCase() === THEATER_LABEL.toLowerCase());
      if (Boolean(kind) === has) continue;
      const remove = !kind;
      try {
        if (client instanceof BingeBanditClient) {
          await client.editLabelAndEdition(item.externalKey, THEATER_LABEL, remove, (cur) => (remove ? (isTheaterEdition(cur) ? '' : cur) : !cur || isTheaterEdition(cur) ? theaterEdition(kind!) : cur));
        } else if (client instanceof PlexClient) {
          await client.setLabel(await client.sectionOf(item.externalKey), 'movie', item.externalKey, THEATER_LABEL, remove);
        } else if (client instanceof JellyfinClient) {
          await client.setTag(item.externalKey, THEATER_LABEL, remove);
        } else continue;
      } catch (err) {
        result.errors.push(`${server}: ${item.title}: ${(err as Error).message}`);
        continue;
      }
      // Kept in step here too, so nothing is sent again before the next sync.
      const next = remove ? labels.filter((l) => l.toLowerCase() !== THEATER_LABEL.toLowerCase()) : [...labels, THEATER_LABEL];
      ctx.db.update(libraryItems).set({ labels: next.length ? JSON.stringify(next) : null }).where(eq(libraryItems.id, item.id)).run();
      if (remove) result.cleared++;
      else result.labelled++;
    }
  }
  return result;
}
