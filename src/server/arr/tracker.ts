import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { notify } from '../notify/service.js';
import type { AppContext } from '../context.js';
import { blocklist, downloadClients, downloads, monitored, type DownloadClientType } from '../db/schema.js';
import { BingeBanditClient } from '../integrations/bingebandit.js';
import { JellyfinClient } from '../integrations/jellyfin.js';
import { EmbyClient } from '../integrations/emby.js';
import { createClient, type ClientItem } from './clients.js';
import { FullDiscError, importDownload, locateDownload, mapRemotePath } from './importer.js';
import { removeUnpacked, unpackDownload } from './unpack.js';
import { removeImportedRelease, removeLeftovers } from './sweep.js';
import { deliverLink } from './direct.js';
import { autoSearch } from './search.js';
import { autoTrailer } from '../trailers/service.js';
import { failBook, importBook } from '../books/service.js';
import { failAlbum, importAlbum } from '../music/service.js';
import { openSecret } from './secrets.js';

const ACTIVE = ['queued', 'downloading', 'paused', 'completed', 'importing'] as const;

/** Speed and time left from the last poll, by download id. Only kept in memory; it changes every poll. */
export const liveStats = new Map<number, { speed: number | null; eta: number | null }>();

/** Asks Plex/Jellyfin/BingeBandit to rescan after an import so new files show up quickly. Best effort. */
export async function refreshMediaServers(ctx: AppContext) {
  ctx.onMediaChanged?.();
  const plex = ctx.settings.get('plex');
  if (plex.enabled && plex.url && plex.token) {
    try {
      const base = plex.url.replace(/\/+$/, '');
      const res = await fetch(`${base}/library/sections`, { headers: { 'X-Plex-Token': plex.token, Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      const body = (await res.json()) as { MediaContainer: { Directory?: { key: string; type: string }[] } };
      for (const d of body.MediaContainer.Directory ?? []) {
        if (d.type === 'movie' || d.type === 'show') {
          await fetch(`${base}/library/sections/${d.key}/refresh`, { headers: { 'X-Plex-Token': plex.token }, signal: AbortSignal.timeout(10_000) });
        }
      }
    } catch {
      // the next scheduled library sync catches up
    }
  }
  const jf = ctx.settings.get('jellyfin');
  if (jf.enabled && jf.url && jf.apiKey) {
    await new JellyfinClient(jf.url, jf.apiKey).refresh().catch(() => undefined);
  }
  const em = ctx.settings.get('emby');
  if (em.enabled && em.url && em.apiKey) {
    await new EmbyClient(em.url, em.apiKey).refresh().catch(() => undefined);
  }
  const bb = ctx.settings.get('bingebandit');
  if (bb.enabled && bb.url && bb.apiKey) {
    await new BingeBanditClient(bb.url, bb.apiKey).refresh().catch(() => undefined);
  }
}

/**
 * Polls download clients, updates progress, imports finished downloads and retries failed ones. Says whether
 * any download changed status (finished, failed, imported, removed), as opposed to only making progress.
 */
export async function trackDownloads(ctx: AppContext): Promise<boolean> {
  const active = ctx.db.select().from(downloads).where(and(inArray(downloads.status, [...ACTIVE]), isNotNull(downloads.clientId))).all();
  for (const id of liveStats.keys()) if (!active.some((d) => d.id === id)) liveStats.delete(id);
  if (!active.length) return false;
  const statusBefore = new Map(active.map((d) => [d.id, d.status]));
  await pollClients(ctx, active);
  const after = ctx.db.select({ id: downloads.id, status: downloads.status }).from(downloads).where(inArray(downloads.id, [...statusBefore.keys()])).all();
  return after.length !== statusBefore.size || after.some((d) => statusBefore.get(d.id) !== d.status);
}

async function pollClients(ctx: AppContext, active: (typeof downloads.$inferSelect)[]): Promise<void> {
  const clientIds = [...new Set(active.map((d) => d.clientId!))];
  let imported = false;
  for (const cid of clientIds) {
    const c = ctx.db.select().from(downloadClients).where(eq(downloadClients.id, cid)).get();
    if (!c) continue;
    // Root folders can send downloads under their own category, so ask for each one in use.
    const categories = [...new Set(active.filter((x) => x.clientId === cid).map((x) => x.category ?? c.category))];
    const client = createClient({ type: c.type as DownloadClientType, name: c.name, url: c.url, username: c.username, password: openSecret(ctx, c.password) });
    let items: ClientItem[];
    try {
      const ids = active.filter((x) => x.clientId === cid && x.downloadId).map((x) => x.downloadId!);
      items = (await Promise.all(categories.map((cat, i) => client.list(cat, i === 0 ? ids : [])))).flat();
    } catch {
      continue; // client offline; try next time
    }
    for (const d of active.filter((x) => x.clientId === cid)) {
      const tag = `mm-${d.id}`;
      const item = items.find((i) => (d.downloadId && i.id.toLowerCase() === d.downloadId.toLowerCase()) || i.tags.includes(tag));
      if (!item) {
        // Removed in the client by hand before finishing.
        if (Date.now() - d.addedAt > 10 * 60 * 1000 && d.status !== 'completed') {
          ctx.db.update(downloads).set({ status: 'removed', error: 'No longer in the download client' }).where(eq(downloads.id, d.id)).run();
        } else if (d.status === 'completed' && d.monitoredId && Date.now() - (d.completedAt ?? d.addedAt) > 30 * 60 * 1000) {
          // Finished but never imported, and the client has dropped it: say so instead of waiting forever.
          ctx.db.update(downloads).set({ status: 'failed', error: `Finished but not imported, and ${c.name} no longer lists it. Import the files from Downloads → Import.` }).where(eq(downloads.id, d.id)).run();
        }
        continue;
      }
      if (!d.downloadId) ctx.db.update(downloads).set({ downloadId: item.id }).where(eq(downloads.id, d.id)).run();
      if (item.status === 'failed') {
        await failDownload(ctx, d.id, item.error ?? 'Download failed in the client');
        continue;
      }
      if (item.status !== 'completed') {
        // Progress that hasn't moved for too long: give up on this release and try another.
        const moved = item.progress > d.progress + 0.0001 || d.progressAt === null || item.status !== 'downloading';
        const stalledFor = ctx.settings.get('downloading').stalledMinutes;
        if (!moved && stalledFor && item.status === 'downloading' && Date.now() - d.progressAt! > stalledFor * 60_000) {
          await client.remove(item.id, true).catch(() => undefined);
          await failDownload(ctx, d.id, `Stalled: no progress for ${stalledFor >= 120 ? `${Math.round(stalledFor / 60)} hours` : `${stalledFor} minutes`}`);
          continue;
        }
        ctx.db
          .update(downloads)
          .set({ status: item.status, progress: item.progress, ...(moved ? { progressAt: Date.now() } : {}) })
          .where(eq(downloads.id, d.id))
          .run();
        liveStats.set(d.id, { speed: item.status === 'downloading' ? (item.speed ?? null) : 0, eta: item.eta ?? null });
        continue;
      }
      liveStats.delete(d.id);
      ctx.db.update(downloads).set({ status: 'importing', progress: 1, completedAt: d.completedAt ?? Date.now() }).where(eq(downloads.id, d.id)).run();
      if (d.bookId && item.outputPath) {
        try {
          await importBook(ctx, d.bookId, mapRemotePath(ctx, item.outputPath));
          ctx.db.update(downloads).set({ status: 'imported', importedAt: Date.now(), outputPath: item.outputPath }).where(eq(downloads.id, d.id)).run();
        } catch (err) {
          ctx.db.update(downloads).set({ status: 'failed', error: (err as Error).message }).where(eq(downloads.id, d.id)).run();
          failBook(ctx, d.bookId, (err as Error).message);
        }
        continue;
      }
      if (d.albumId && item.outputPath) {
        try {
          await importAlbum(ctx, d.albumId, mapRemotePath(ctx, item.outputPath));
          ctx.db.update(downloads).set({ status: 'imported', importedAt: Date.now(), outputPath: item.outputPath }).where(eq(downloads.id, d.id)).run();
        } catch (err) {
          ctx.db.update(downloads).set({ status: 'failed', error: (err as Error).message }).where(eq(downloads.id, d.id)).run();
          failAlbum(ctx, d.albumId, (err as Error).message);
        }
        continue;
      }
      if (!d.monitoredId && !d.bookId && !d.albumId && d.destination && item.outputPath) {
        await deliverLink(ctx, d.id, mapRemotePath(ctx, item.outputPath), ctx.settings.get('media').importMode);
        const media = ctx.settings.get('media');
        // Only once it's safely in its folder: left in the downloads folder, or not delivered, the client's copy is the only one.
        const delivered = ctx.db.select({ status: downloads.status }).from(downloads).where(eq(downloads.id, d.id)).get()?.status === 'imported';
        if (delivered && media.removeCompletedDownloads) await client.remove(item.id, media.importMode !== 'hardlink').catch(() => undefined);
        continue;
      }
      if (!d.monitoredId || !item.outputPath) {
        // A client that never says where it saved a finished download would leave it here forever.
        const stuck = d.monitoredId && Date.now() - (d.completedAt ?? Date.now()) > 30 * 60 * 1000;
        ctx.db
          .update(downloads)
          .set(stuck ? { status: 'failed', error: `${c.name} finished it but didn't say where the files are. Import them from Downloads → Import.` } : { status: 'completed' })
          .where(eq(downloads.id, d.id))
          .run();
        continue;
      }
      try {
        // A download that arrived packed (RAR, 7z, zip) is unpacked first; the unpacked copy goes once it's imported.
        const location = locateDownload(ctx, item.outputPath);
        const unpacked = await unpackDownload(ctx, location);
        const r = await importDownload(ctx, d.id, item.outputPath, { holdUnmatched: true });
        if (unpacked) removeUnpacked(location);
        // Moved into the library: the release folder only holds leftovers (.nfo, artwork) now.
        if (r.imported.length || r.held.length) removeLeftovers(ctx, location);
        // A usenet download has nothing to seed: its archives and the episodes the library already had go too.
        if ((r.imported.length || r.held.length) && d.protocol === 'usenet') removeImportedRelease(ctx, location);
        if (r.imported.length) {
          imported = true;
          const row = ctx.db.select().from(monitored).where(eq(monitored.id, d.monitoredId)).get();
          if (row) void autoTrailer(ctx, row).catch(() => undefined);
        }
        // Episodes held for review have their own copy in the review folder, so the client's is done with too.
        if (r.imported.length || r.held.length) {
          if (ctx.settings.get('media').removeCompletedDownloads) {
            // Torrents with a seeding goal stay until it's met (see cleanUpSeeding).
            if (d.protocol === 'torrent' && seedGoal(ctx) && !seedingDone(ctx, item)) ctx.db.update(downloads).set({ seeding: true }).where(eq(downloads.id, d.id)).run();
            // With hardlinks the library copy survives; with copy/move the client data is no longer needed.
            else await client.remove(item.id, ctx.settings.get('media').importMode !== 'hardlink').catch(() => undefined);
          }
        }
      } catch (err) {
        // A full disc copy will never import: blocklist it and look for a release that will.
        if (err instanceof FullDiscError) await failDownload(ctx, d.id, `${err.message} The release is blocklisted so it isn't grabbed again.`);
        else ctx.db.update(downloads).set({ status: 'failed', error: (err as Error).message }).where(eq(downloads.id, d.id)).run();
      }
    }
  }
  if (imported) await refreshMediaServers(ctx);
}

/** Is there a seeding goal for torrents at all? */
const seedGoal = (ctx: AppContext) => {
  const s = ctx.settings.get('downloading');
  return s.seedRatio > 0 || s.seedMinutes > 0;
};

/** Has a torrent seeded enough: the ratio or the time, whichever comes first. */
export function seedingDone(ctx: AppContext, item: Pick<ClientItem, 'ratio' | 'seedingSeconds'>, importedAt?: number | null): boolean {
  const s = ctx.settings.get('downloading');
  if (s.seedRatio > 0 && item.ratio !== undefined && item.ratio >= s.seedRatio) return true;
  // Clients that don't report seeding time count from the import.
  const seconds = item.seedingSeconds ?? (importedAt ? (Date.now() - importedAt) / 1000 : undefined);
  if (s.seedMinutes > 0 && seconds !== undefined && seconds >= s.seedMinutes * 60) return true;
  return !seedGoal(ctx);
}

/** Removes imported torrents from their client once they've seeded enough. */
export async function cleanUpSeeding(ctx: AppContext): Promise<number> {
  const rows = ctx.db.select().from(downloads).where(and(eq(downloads.seeding, true), isNotNull(downloads.clientId))).all();
  let removed = 0;
  for (const cid of [...new Set(rows.map((r) => r.clientId!))]) {
    const c = ctx.db.select().from(downloadClients).where(eq(downloadClients.id, cid)).get();
    const mine = rows.filter((r) => r.clientId === cid);
    if (!c) {
      for (const r of mine) ctx.db.update(downloads).set({ seeding: false }).where(eq(downloads.id, r.id)).run();
      continue;
    }
    const client = createClient({ type: c.type as DownloadClientType, name: c.name, url: c.url, username: c.username, password: openSecret(ctx, c.password) });
    let items: ClientItem[];
    try {
      const categories = [...new Set(mine.map((x) => x.category ?? c.category))];
      items = (await Promise.all(categories.map((cat, i) => client.list(cat, i === 0 ? mine.filter((x) => x.downloadId).map((x) => x.downloadId!) : [])))).flat();
    } catch {
      continue;
    }
    for (const r of mine) {
      const item = items.find((i) => (r.downloadId && i.id.toLowerCase() === r.downloadId.toLowerCase()) || i.tags.includes(`mm-${r.id}`));
      if (item && !seedingDone(ctx, item, r.importedAt)) continue;
      if (item) await client.remove(item.id, ctx.settings.get('media').importMode !== 'hardlink').catch(() => undefined);
      ctx.db.update(downloads).set({ seeding: false }).where(eq(downloads.id, r.id)).run();
      removed++;
    }
  }
  return removed;
}

/** Marks a download failed, blocklists the release, and looks for another one. */
export async function failDownload(ctx: AppContext, id: number, reason: string, retry = true) {
  const d = ctx.db.select().from(downloads).where(eq(downloads.id, id)).get();
  if (!d) return;
  ctx.db.update(downloads).set({ status: 'failed', error: reason }).where(eq(downloads.id, id)).run();
  notify(ctx, { event: 'download.failed', title: 'Download failed', message: `${d.title}: ${reason}`, data: { downloadId: id } });
  if (d.bookId) failBook(ctx, d.bookId, reason);
  if (d.albumId) failAlbum(ctx, d.albumId, reason);
  if (!d.monitoredId) return;
  ctx.db.insert(blocklist).values({ monitoredId: d.monitoredId, releaseTitle: d.title, indexer: d.indexer, reason, createdAt: Date.now() }).run();
  const row = ctx.db.select().from(monitored).where(eq(monitored.id, d.monitoredId)).get();
  if (row && retry) {
    const ep = d.episodes ? (JSON.parse(d.episodes) as { season: number; episodes: number[] }) : null;
    await autoSearch(ctx, row, ep ? { season: ep.season } : undefined).catch(() => 0);
  }
}
